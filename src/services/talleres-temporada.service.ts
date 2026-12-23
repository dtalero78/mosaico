import 'server-only';
import type { PoolClient } from 'pg';
import { query, queryMany, queryOne, withTransaction } from '@/lib/postgres';
import { ValidationError, ConflictError, NotFoundError, ForbiddenError } from '@/lib/errors';
import { esFestivoChile } from '@/lib/festivos-chile';
import { eventDurationMin } from '@/lib/event-duration';
import { TIPOS_TALLER } from '@/lib/tipos-sesion';
import { ids } from '@/lib/id-generator';
import { CalendarioRepository } from '@/repositories/calendar.repository';
import { BookingRepository } from '@/repositories/booking.repository';
import { AdminEventsRepository } from '@/repositories/admin-events.repository';
import { fechasFestivasPersonalizadas } from './festivos-personalizados.service';
import {
  TEMPORADAS, DIAS_TALLER, HORA_VALIDA, NOMBRE_DIA, fechasDeHorario, grupoDeCursos, intervalosSeSolapan,
  minutosLocales, vigenteDesde, type Temporada,
} from '@/lib/talleres-temporada';

/**
 * Talleres de temporada (Servicio › Talleres temporada) — verano/invierno.
 *
 * Modelo (ver scripts/create-talleres-temporada.js):
 *   TALLER ─ HORARIO (día + hora fijos) ─ SALA (guía + cupo) ─ EVENTO (CALENDARIO, tipo CLUB)
 * El estudiante se inscribe AL HORARIO (una vez, índice único parcial) y el sistema le
 * da la sala con menos inscritos que tenga cupo; sus agendamientos son uno por evento
 * futuro de esa sala. Los eventos siguen siendo CLUB normales (marcados con
 * `tallerSalaId`), así que asistencia, Control de Horas e informes funcionan igual.
 *
 * Los cambios de gestión (abrir sala, mover, retirar, cerrar) rigen desde el LUNES
 * SIGUIENTE (hora de Chile): lo anterior queda como historia.
 */

const TZ = 'America/Santiago';
const hoyChile = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
const nuevoId = (p: string) => `${p}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 9)}`;
const DURACION_MIN = eventDurationMin('CLUB');
const up = (v: unknown) => String(v ?? '').trim().toUpperCase();

export interface Actor { email?: string | null; nombre?: string | null }

// ───────────────────────── Creación ─────────────────────────

export interface HorarioInput { diaSemana: number; hora: string; tipo: string; tematica: string; guiaId: string; cupo: number }
export interface CrearInput {
  temporada: Temporada;
  todasCampanias?: boolean; campanias?: string[];
  cursos: string[];
  todosSalones?: boolean; salones?: string[];
  inicio: string;
  horarios: HorarioInput[];
}

/** Catálogos de la pantalla de creación. */
export async function opcionesCreacion() {
  const [campanias, cursos, guias] = await Promise.all([
    query<{ campaign: string }>(`SELECT DISTINCT "campaign" FROM "CURSOS_CAMPAIGN" WHERE "activa" = true ORDER BY "campaign" DESC`),
    query<{ campaign: string; tipoCurso: string; salon: string | null }>(
      `SELECT DISTINCT "campaign","tipoCurso","salon" FROM "CURSOS_CAMPAIGN"
        WHERE "activa" = true AND UPPER("tipoCurso") <> 'IMPULSA' ORDER BY "campaign","tipoCurso","salon"`),
    query<{ _id: string; nombreCompleto: string }>(
      `SELECT "_id","nombreCompleto" FROM "GUIAS" WHERE "activo" = true ORDER BY "nombreCompleto"`),
  ]);
  return {
    campanias: campanias.rows.map((r) => r.campaign),
    cursos: cursos.rows,                     // para armar curso y salón según la campaña elegida
    guias: guias.rows,
    tipos: [...TIPOS_TALLER],
  };
}

const unir = (todos: boolean | undefined, lista: string[] | undefined) =>
  todos ? 'Todos' : (lista || []).map((x) => String(x).trim()).filter(Boolean).join(', ');

interface EventoPlan { horarioIdx: number; fecha: string; hora: string; iso: string; guiaId: string }

/** Valida y calcula todas las fechas, con los cruces de guía. NO escribe. */
export async function planificar(input: CrearInput) {
  if (!TEMPORADAS.includes(input.temporada)) throw new ValidationError('Elige la temporada: Verano o Invierno.');
  const g = grupoDeCursos(input.cursos || []);
  if ('error' in g) throw new ValidationError(g.error);
  if (!input.todasCampanias && !(input.campanias || []).length) throw new ValidationError('Elige al menos una campaña o "Todas las campañas".');
  if (!input.todosSalones && !(input.salones || []).length) throw new ValidationError('Elige al menos un salón o "Todos los salones".');
  const inicio = String(input.inicio || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(inicio)) throw new ValidationError('Indica la fecha de inicio.');
  if (inicio < hoyChile()) throw new ValidationError('La fecha de inicio no puede ser anterior a hoy.');
  const horarios = input.horarios || [];
  if (!horarios.length) throw new ValidationError('Deja al menos un horario.');

  const vistos = new Set<string>();
  for (const [i, h] of horarios.entries()) {
    const n = `Horario ${i + 1} (${NOMBRE_DIA[h.diaSemana] ?? '?'} ${h.hora})`;
    if (!(DIAS_TALLER as readonly number[]).includes(Number(h.diaSemana))) throw new ValidationError(`${n}: el día debe ser martes, miércoles o jueves.`);
    if (!HORA_VALIDA.test(String(h.hora || ''))) throw new ValidationError(`${n}: hora no válida.`);
    if (!(TIPOS_TALLER as readonly string[]).includes(up(h.tipo))) throw new ValidationError(`${n}: elige el tipo de taller.`);
    if (!String(h.tematica || '').trim()) throw new ValidationError(`${n}: la temática es obligatoria.`);
    if (!String(h.guiaId || '').trim()) throw new ValidationError(`${n}: asigna un guía.`);
    if (!Number.isInteger(Number(h.cupo)) || Number(h.cupo) <= 0) throw new ValidationError(`${n}: el cupo es obligatorio y debe ser mayor que 0.`);
    const k = `${h.diaSemana}|${h.hora}`;
    if (vistos.has(k)) throw new ValidationError(`${n}: está repetido.`);
    vistos.add(k);
  }
  const guiasOk = await queryMany<{ _id: string; nombreCompleto: string }>(
    `SELECT "_id","nombreCompleto" FROM "GUIAS" WHERE "_id" = ANY($1) AND "activo" = true`, [horarios.map((h) => h.guiaId)]);
  const nombreGuia = new Map(guiasOk.map((x) => [x._id, x.nombreCompleto]));
  for (const h of horarios) if (!nombreGuia.has(h.guiaId)) throw new ValidationError('Hay un guía que no existe o está inactivo.');

  // Festivos de Chile y días declarados por Académico (globales). Un día de receso NO
  // cuenta: el receso es justamente cuando se dictan los talleres.
  const declarados = await fechasFestivasPersonalizadas().catch(() => new Set<string>());
  const sinClase = (f: string) => esFestivoChile(f) || declarados.has(f);

  const eventos: EventoPlan[] = [];
  const porHorario = horarios.map((h, i) => {
    const fechas = fechasDeHorario({ inicio, diaSemana: h.diaSemana, sinClase });
    for (const f of fechas) eventos.push({ horarioIdx: i, fecha: f, hora: h.hora, iso: '', guiaId: h.guiaId });
    return fechas;
  });

  // Hora de Chile → UTC, fecha por fecha (nunca un desfase fijo).
  const iso = await queryMany<{ f: string; h: string; iso: string }>(
    `SELECT t.f, t.h, to_char(((t.f || ' ' || t.h)::timestamp AT TIME ZONE '${TZ}') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS iso
       FROM unnest($1::text[], $2::text[]) AS t(f, h)`, [eventos.map((e) => e.fecha), eventos.map((e) => e.hora)]);
  const mapaIso = new Map(iso.map((r) => [`${r.f}|${r.h}`, r.iso]));
  for (const e of eventos) e.iso = mapaIso.get(`${e.fecha}|${e.hora}`) || '';

  // Cruces de guía: por solape real de tiempo (duración del taller).
  const conflictos: string[] = [];
  const nom = (e: EventoPlan) => `${nombreGuia.get(e.guiaId)} · ${e.fecha} ${e.hora}`;
  for (let a = 0; a < eventos.length; a++) {
    for (let b = a + 1; b < eventos.length; b++) {
      const x = eventos[a], y = eventos[b];
      if (x.guiaId !== y.guiaId || x.fecha !== y.fecha) continue;
      if (intervalosSeSolapan(minutosLocales(x.fecha, x.hora), DURACION_MIN, minutosLocales(y.fecha, y.hora), DURACION_MIN)) {
        conflictos.push(`${nombreGuia.get(x.guiaId)} tiene dos horarios que se pisan el ${x.fecha} (${x.hora} y ${y.hora}).`);
      }
    }
  }
  const vistosConf = new Set<string>();
  for (const e of eventos) {
    const ev = await CalendarioRepository.findAdvisorTimeConflicts(e.guiaId, e.iso, DURACION_MIN);
    const adm = await AdminEventsRepository.findConflictsInAdminEvents([e.guiaId], e.iso, 1);
    const k = `${e.guiaId}|${e.fecha}|${e.hora}`;
    if (vistosConf.has(k)) continue;
    if (ev.length) { vistosConf.add(k); conflictos.push(`${nom(e)}: el guía ya tiene ${ev[0].tipo || 'un evento'}${ev[0].tituloONivel ? ` (${ev[0].tituloONivel})` : ''} a esa hora.`); }
    else if (adm.length) { vistosConf.add(k); conflictos.push(`${nom(e)}: el guía tiene un evento administrativo (${adm[0].tipo}) a esa hora.`); }
  }

  // Aviso (no bloquea): clases regulares del alcance en esas fechas.
  const avisos: string[] = [];
  const fechasUnicas = Array.from(new Set(eventos.map((e) => e.fecha)));
  const params: any[] = [fechasUnicas, input.cursos.map(up)];
  let sqlAv = `SELECT ((c."dia" AT TIME ZONE '${TZ}')::date)::text AS f, COUNT(*)::int AS n
       FROM "CALENDARIO" c JOIN "CURSOS_CAMPAIGN" cc ON cc."_id" = c."cursoCampaignId"
      WHERE UPPER(COALESCE(c."tipo",'SESSION')) = 'SESSION' AND ((c."dia" AT TIME ZONE '${TZ}')::date)::text = ANY($1)
        AND UPPER(cc."tipoCurso") = ANY($2)`;
  if (!input.todasCampanias) { params.push(input.campanias); sqlAv += ` AND cc."campaign" = ANY($${params.length})`; }
  if (!input.todosSalones) { params.push(input.salones); sqlAv += ` AND cc."salon" = ANY($${params.length})`; }
  sqlAv += ` GROUP BY 1 ORDER BY 1`;
  const reg = await queryMany<{ f: string; n: number }>(sqlAv, params);
  if (reg.length) {
    avisos.push(`En ${reg.length} de esas fechas el alcance aún tiene clases regulares (${reg.slice(0, 5).map((r) => `${r.f}: ${r.n}`).join(', ')}${reg.length > 5 ? '…' : ''}). Si es un período de receso, defínelo en Académico › Sesiones › Suspende sesión › Receso.`);
  }

  return {
    grupo: g.grupo, inicio,
    horarios: horarios.map((h, i) => ({
      ...h, guiaNombre: nombreGuia.get(h.guiaId) || '',
      fechas: eventos.filter((e) => e.horarioIdx === i).map((e) => ({ fecha: e.fecha, hora: e.hora, iso: e.iso })),
    })),
    totalEventos: eventos.length,
    conflictos, avisos,
  };
}

/** Crea el taller completo en UNA transacción: se crean todos los eventos o ninguno. */
export async function crear(input: CrearInput, actor: Actor) {
  const plan = await planificar(input);
  if (plan.conflictos.length) throw new ConflictError(`No se puede guardar:\n${plan.conflictos.slice(0, 8).join('\n')}`);

  const zooms = new Map((await queryMany<{ _id: string; zoom: string | null }>(
    `SELECT "_id","zoom" FROM "GUIAS" WHERE "_id" = ANY($1)`, [input.horarios.map((h) => h.guiaId)])).map((g) => [g._id, g.zoom]));
  const campaign = unir(input.todasCampanias, input.campanias);
  const curso = input.cursos.map(up).join(', ');
  const salon = unir(input.todosSalones, input.salones);
  const tallerId = nuevoId('ttp');
  const etiqueta = input.temporada === 'INVIERNO' ? 'Invierno' : 'Verano';

  await withTransaction(async (client) => {
    await client.query(
      `INSERT INTO "TALLERES_TEMPORADA" ("_id","temporada","grupo","campaign","curso","salon","inicio","creadoPor","creadoPorNombre")
       VALUES ($1,$2,$3,$4,$5,$6,$7::date,$8,$9)`,
      [tallerId, input.temporada, plan.grupo, campaign, curso, salon, plan.inicio, actor.email || null, actor.nombre || null]);
    for (const h of plan.horarios) {
      const horarioId = nuevoId('tth');
      const salaId = nuevoId('tts');
      await client.query(
        `INSERT INTO "TALLERES_TEMPORADA_HORARIOS" ("_id","tallerId","diaSemana","hora","tipo","tematica","cupo") VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [horarioId, tallerId, h.diaSemana, h.hora, up(h.tipo), h.tematica.trim(), h.cupo]);
      await client.query(
        `INSERT INTO "TALLERES_TEMPORADA_SALAS" ("_id","horarioId","numero","guiaId","cupo","abiertaDesde") VALUES ($1,$2,1,$3,$4,$5::date)`,
        [salaId, horarioId, h.guiaId, h.cupo, plan.inicio]);
      for (const f of h.fechas) {
        await insertarEvento(client, {
          iso: f.iso, fecha: f.fecha, hora: f.hora, guiaId: h.guiaId, zoom: zooms.get(h.guiaId) || null,
          tipo: up(h.tipo), tematica: h.tematica.trim(), cupo: h.cupo, campaign, curso, salon,
          tallerId, horarioId, salaId, temporada: input.temporada, etiqueta,
        });
      }
    }
    await client.query(
      `INSERT INTO "TALLERES_TEMPORADA_LOG" ("_id","tallerId","accion","detalle","realizadoPor","realizadoPorNombre") VALUES ($1,$2,'CREAR',$3::jsonb,$4,$5)`,
      [nuevoId('ttl'), tallerId, JSON.stringify({ temporada: input.temporada, horarios: plan.horarios.length, eventos: plan.totalEventos }), actor.email || null, actor.nombre || null]);
  });
  return { tallerId, horarios: plan.horarios.length, eventos: plan.totalEventos };
}

async function insertarEvento(client: PoolClient, e: {
  iso: string; fecha: string; hora: string; guiaId: string; zoom: string | null; tipo: string; tematica: string; cupo: number;
  campaign: string; curso: string; salon: string; tallerId: string; horarioId: string; salaId: string; temporada: string; etiqueta: string;
}) {
  const titulo = `Taller ${e.etiqueta} · ${e.tipo}`;
  return CalendarioRepository.create({
    _id: ids.event(), dia: e.iso, fecha: e.fecha, hora: e.hora, advisor: e.guiaId,
    nivel: e.curso, step: null, tipo: 'CLUB', evento: 'CLUB',
    titulo, nombreEvento: e.tipo, tituloONivel: `${e.curso} - ${e.tipo}`, club: e.tipo,
    linkZoom: e.zoom, limiteUsuarios: e.cupo, observaciones: e.tematica,
    campaign: e.campaign, curso: e.curso, salon: e.salon,
    duracionMin: null, eventoCompartidoId: null,
    tallerTemporadaId: e.tallerId, tallerHorarioId: e.horarioId, tallerSalaId: e.salaId, temporada: e.temporada, tematica: e.tematica,
  }, client);
}

// ───────────────────────── Listado y gestión ─────────────────────────

/** Eventos que rigen un cambio: desde el lunes siguiente (instante UTC del 00:00 de Chile). */
function vigencia() {
  const desde = vigenteDesde(hoyChile());
  return { desde, ts: `(('${desde}')::timestamp AT TIME ZONE '${TZ}')` };
}

export async function listar() {
  const talleres = await queryMany<any>(
    `SELECT t."_id", t."temporada", t."grupo", t."campaign", t."curso", t."salon", t."inicio"::text AS "inicio",
            t."activo", t."creadoPorNombre", t."_createdDate"::text AS "creado"
       FROM "TALLERES_TEMPORADA" t ORDER BY t."_createdDate" DESC LIMIT 100`);
  if (!talleres.length) return [];
  const tallerIds = talleres.map((t) => t._id);
  const horarios = await queryMany<any>(
    `SELECT h.*,
            (SELECT COUNT(*)::int FROM "CALENDARIO" c WHERE c."tallerHorarioId" = h."_id" AND c."dia" > NOW()
               AND c."_id" = (SELECT MIN(c2."_id") FROM "CALENDARIO" c2 WHERE c2."tallerHorarioId" = h."_id" AND c2."dia" = c."dia")) AS "eventosPorComenzar"
       FROM "TALLERES_TEMPORADA_HORARIOS" h WHERE h."tallerId" = ANY($1) ORDER BY h."diaSemana", h."hora"`, [tallerIds]);
  const horarioIds = horarios.map((h) => h._id);
  const salas = horarioIds.length ? await queryMany<any>(
    `SELECT s.*, g."nombreCompleto" AS "guiaNombre",
            (SELECT COUNT(*)::int FROM "TALLERES_TEMPORADA_INSCRIPCIONES" i WHERE i."salaId" = s."_id" AND i."activa") AS "inscritos",
            (SELECT COUNT(*)::int FROM "TALLERES_TEMPORADA_INSCRIPCIONES" i WHERE i."salaId" = s."_id" AND i."activa" AND i."sobrecupoAutorizadoPor" IS NOT NULL) AS "sobrecupos",
            (SELECT COUNT(*)::int FROM "ACADEMICA_BOOKINGS" b JOIN "CALENDARIO" c ON c."_id" = COALESCE(b."eventoId", b."idEvento")
               WHERE c."tallerSalaId" = s."_id" AND c."dia" < NOW() AND b."cancelo" = false) AS "agendadosPasados",
            (SELECT COUNT(*)::int FROM "ACADEMICA_BOOKINGS" b JOIN "CALENDARIO" c ON c."_id" = COALESCE(b."eventoId", b."idEvento")
               WHERE c."tallerSalaId" = s."_id" AND c."dia" < NOW() AND b."cancelo" = false AND (b."asistio" = true OR b."asistencia" = true)) AS "asistieron"
       FROM "TALLERES_TEMPORADA_SALAS" s LEFT JOIN "GUIAS" g ON g."_id" = s."guiaId"
      WHERE s."horarioId" = ANY($1) ORDER BY s."numero"`, [horarioIds]) : [];
  return talleres.map((t) => ({
    ...t,
    horarios: horarios.filter((h) => h.tallerId === t._id).map((h) => ({
      ...h,
      salas: salas.filter((s) => s.horarioId === h._id).map((s) => ({ ...s, sobrecupo: s.inscritos > s.cupo })),
    })),
  }));
}

/** Inscritos de un horario (para elegir a quién mover o retirar). */
export async function inscritosDeHorario(horarioId: string) {
  return queryMany<any>(
    `SELECT i."_id" AS "inscripcionId", i."salaId", i."academicaId", s."numero" AS "sala",
            a."primerNombre", a."primerApellido", a."numeroId", i."sobrecupoAutorizadoPor"
       FROM "TALLERES_TEMPORADA_INSCRIPCIONES" i
       JOIN "TALLERES_TEMPORADA_SALAS" s ON s."_id" = i."salaId"
       JOIN "ACADEMICA" a ON a."_id" = i."academicaId"
      WHERE i."horarioId" = $1 AND i."activa" ORDER BY s."numero", a."primerApellido", a."primerNombre"`, [horarioId]);
}

async function horarioConTaller(horarioId: string) {
  const h = await queryOne<any>(
    `SELECT h.*, t."temporada", t."campaign", t."curso", t."salon", t."_id" AS "tallerId"
       FROM "TALLERES_TEMPORADA_HORARIOS" h JOIN "TALLERES_TEMPORADA" t ON t."_id" = h."tallerId" WHERE h."_id" = $1`, [horarioId]);
  if (!h) throw new NotFoundError('Horario', horarioId);
  return h;
}

/** Si al horario no le quedan eventos desde el lunes, el cambio se bloquea. */
async function exigirEventosDesdeVigencia(horarioId: string) {
  const v = vigencia();
  const r = await queryOne<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM "CALENDARIO" WHERE "tallerHorarioId" = $1 AND "dia" >= ${v.ts}`, [horarioId]);
  if (!r || r.n === 0) {
    throw new ValidationError(`A este horario no le quedan eventos desde el lunes ${v.desde}: ya no se puede cambiar.`);
  }
  return v;
}

async function datosAlumno(client: PoolClient, academicaId: string) {
  const r = await client.query(
    `SELECT "_id","numeroId","primerNombre","primerApellido","celular","plataforma" FROM "ACADEMICA" WHERE "_id" = $1`, [academicaId]);
  if (!r.rows[0]) throw new NotFoundError('Estudiante', academicaId);
  return r.rows[0];
}

/**
 * Agenda al estudiante en los eventos de la sala que empiezan desde `desdeSql`
 * (una expresión SQL de tiempo) y a los que aún no está agendado. Devuelve las ids creadas.
 */
async function agendarEnSala(client: PoolClient, o: {
  inscripcionId: string; academicaId: string; salaId: string; desdeSql: string; origen: string; agendadoPor: string;
}): Promise<string[]> {
  const al = await datosAlumno(client, o.academicaId);
  const evs = (await client.query(
    `SELECT c.* FROM "CALENDARIO" c
      WHERE c."tallerSalaId" = $1 AND c."dia" >= GREATEST(${o.desdeSql}, NOW())
        AND NOT EXISTS (SELECT 1 FROM "ACADEMICA_BOOKINGS" b
                         WHERE (b."idEstudiante" = $2 OR b."studentId" = $2)
                           AND (b."eventoId" = c."_id" OR b."idEvento" = c."_id") AND b."cancelo" = false)
      ORDER BY c."dia"`, [o.salaId, o.academicaId])).rows;
  const creadas: string[] = [];
  for (const ev of evs) {
    // Un índice único (alumno, evento) cuenta también los cancelados: si ya tuvo un
    // agendamiento en este evento (movido o retirado antes), se REACTIVA en vez de insertar.
    const reactivado = await client.query(
      `UPDATE "ACADEMICA_BOOKINGS" SET "cancelo" = false, "canceladoPor" = NULL, "canceladoEn" = NULL, "motivoCancelacion" = NULL,
              "tallerInscripcionId" = $3, "advisor" = $4, "linkZoom" = $5, "agendadoPor" = $6, "fechaAgendamiento" = $7, "_updatedDate" = NOW()
        WHERE "studentId" = $1 AND "eventoId" = $2 AND "cancelo" = true RETURNING "_id"`,
      [o.academicaId, ev._id, o.inscripcionId, ev.advisor, ev.linkZoom, o.agendadoPor, new Date().toISOString()]);
    if (reactivado.rows[0]) {
      await client.query(`UPDATE "CALENDARIO" SET "inscritos" = COALESCE("inscritos",0) + 1, "_updatedDate" = NOW() WHERE "_id" = $1`, [ev._id]);
      creadas.push(reactivado.rows[0]._id);
      continue;
    }
    const bid = ids.booking();
    await client.query(
      `INSERT INTO "ACADEMICA_BOOKINGS"
         ("_id","eventoId","idEvento","studentId","idEstudiante","primerNombre","primerApellido","numeroId","celular","plataforma",
          "nivel","step","advisor","fecha","fechaEvento","hora","tipo","tipoEvento","linkZoom","nombreEvento","tituloONivel",
          "asistio","asistencia","participacion","noAprobo","cancelo","agendadoPor","agendadoPorEmail","agendadoPorRol",
          "fechaAgendamiento","origen","tallerInscripcionId","_createdDate","_updatedDate")
       VALUES ($1,$2,$2,$3,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$21,$13,'CLUB','CLUB',$14,$15,$16,false,false,false,false,false,$17,'',$18,$22,$19,$20,NOW(),NOW())`,
      [bid, ev._id, o.academicaId, al.primerNombre || '', al.primerApellido || '', al.numeroId || '', al.celular || '', al.plataforma || null,
       ev.nivel || '', ev.step || null, ev.advisor, ev.dia, ev.hora, ev.linkZoom,
       // El alumno ve la temática en su agenda junto al tipo del taller.
       `${ev.nombreEvento || ev.titulo || ''}${ev.tematica ? ` · ${ev.tematica}` : ''}`, ev.tituloONivel || ev.nivel,
       o.agendadoPor, o.origen === 'PANEL_EST' ? 'ESTUDIANTE' : 'SERVICIO', o.origen, o.inscripcionId, ev.dia, new Date().toISOString()]);
    await client.query(`UPDATE "CALENDARIO" SET "inscritos" = COALESCE("inscritos",0) + 1, "_updatedDate" = NOW() WHERE "_id" = $1`, [ev._id]);
    creadas.push(bid);
  }
  return creadas;
}

/** Cancela sus agendamientos de la inscripción desde `desdeSql` y descuenta los contadores. */
async function cancelarDesde(client: PoolClient, inscripcionId: string, desdeSql: string, motivo: string, actor: Actor) {
  const r = await client.query(
    `UPDATE "ACADEMICA_BOOKINGS" SET "cancelo" = true, "canceladoPor" = $2, "canceladoEn" = NOW(), "motivoCancelacion" = $3, "_updatedDate" = NOW()
      WHERE "tallerInscripcionId" = $1 AND "cancelo" = false AND "fechaEvento" >= ${desdeSql}
      RETURNING COALESCE("eventoId","idEvento") AS ev`, [inscripcionId, actor.email || null, motivo]);
  for (const row of r.rows) {
    await client.query(`UPDATE "CALENDARIO" SET "inscritos" = GREATEST(COALESCE("inscritos",0) - 1, 0), "_updatedDate" = NOW() WHERE "_id" = $1`, [row.ev]);
  }
  return r.rows.length;
}

async function bitacora(client: PoolClient, tallerId: string, accion: string, detalle: any, desde: string | null, actor: Actor) {
  await client.query(
    `INSERT INTO "TALLERES_TEMPORADA_LOG" ("_id","tallerId","accion","detalle","vigenteDesde","realizadoPor","realizadoPorNombre")
     VALUES ($1,$2,$3,$4::jsonb,$5::date,$6,$7)`, [nuevoId('ttl'), tallerId, accion, JSON.stringify(detalle), desde, actor.email || null, actor.nombre || null]);
}

/** Mueve estudiantes a otra sala del MISMO horario, dentro de la transacción. */
async function moverTx(client: PoolClient, o: {
  horarioId: string; haciaSalaId: string; academicaIds: string[]; v: { desde: string; ts: string }; actor: Actor; permitirSobrecupo: boolean;
}) {
  const sala = (await client.query(
    `SELECT s.*, (SELECT COUNT(*)::int FROM "TALLERES_TEMPORADA_INSCRIPCIONES" i WHERE i."salaId" = s."_id" AND i."activa") AS inscritos
       FROM "TALLERES_TEMPORADA_SALAS" s WHERE s."_id" = $1 AND s."horarioId" = $2 FOR UPDATE`, [o.haciaSalaId, o.horarioId])).rows[0];
  if (!sala || !sala.activa) throw new ValidationError('La sala de destino no existe en este horario o está cerrada.');
  const aMover: any[] = [];
  for (const acad of o.academicaIds) {
    const ins = (await client.query(
      `SELECT * FROM "TALLERES_TEMPORADA_INSCRIPCIONES" WHERE "horarioId" = $1 AND "academicaId" = $2 AND "activa" = true`, [o.horarioId, acad])).rows[0];
    if (!ins) throw new ValidationError('Un estudiante no está inscrito en este horario.');
    if (ins.salaId !== o.haciaSalaId) aMover.push(ins);
  }
  if (!aMover.length) return 0;
  const sobra = sala.inscritos + aMover.length > sala.cupo;
  if (sobra && !o.permitirSobrecupo) {
    throw new ForbiddenError(`La sala ${sala.numero} tiene cupo ${sala.cupo} y ya hay ${sala.inscritos}: pasarse requiere el permiso de sobrecupo.`);
  }
  for (const ins of aMover) {
    await cancelarDesde(client, ins._id, o.v.ts, 'Movido de sala (taller de temporada)', o.actor);
    await client.query(
      `UPDATE "TALLERES_TEMPORADA_INSCRIPCIONES" SET "salaId" = $2, "sobrecupoAutorizadoPor" = $3 WHERE "_id" = $1`,
      [ins._id, o.haciaSalaId, sobra ? (o.actor.email || 'sobrecupo') : null]);
    await agendarEnSala(client, {
      inscripcionId: ins._id, academicaId: ins.academicaId, salaId: o.haciaSalaId, desdeSql: o.v.ts,
      origen: 'TEMPORADA', agendadoPor: o.actor.nombre || o.actor.email || 'Servicio',
    });
  }
  return aMover.length;
}

export async function moverEstudiantes(horarioId: string, haciaSalaId: string, academicaIds: string[], actor: Actor, permitirSobrecupo: boolean) {
  if (!academicaIds?.length) throw new ValidationError('Elige al menos un estudiante.');
  const h = await horarioConTaller(horarioId);
  const v = await exigirEventosDesdeVigencia(horarioId);
  const n = await withTransaction(async (client) => {
    const movidos = await moverTx(client, { horarioId, haciaSalaId, academicaIds, v, actor, permitirSobrecupo });
    await bitacora(client, h.tallerId, 'MOVER', { horarioId, haciaSalaId, academicaIds }, v.desde, actor);
    return movidos;
  });
  return { movidos: n, vigenteDesde: v.desde };
}

export async function retirarEstudiantes(horarioId: string, academicaIds: string[], actor: Actor) {
  if (!academicaIds?.length) throw new ValidationError('Elige al menos un estudiante.');
  const h = await horarioConTaller(horarioId);
  const v = await exigirEventosDesdeVigencia(horarioId);
  const n = await withTransaction(async (client) => {
    let cuenta = 0;
    for (const acad of academicaIds) {
      const ins = (await client.query(
        `SELECT * FROM "TALLERES_TEMPORADA_INSCRIPCIONES" WHERE "horarioId" = $1 AND "academicaId" = $2 AND "activa" = true FOR UPDATE`, [horarioId, acad])).rows[0];
      if (!ins) continue;
      await cancelarDesde(client, ins._id, v.ts, 'Retirado del horario (taller de temporada)', actor);
      await client.query(`UPDATE "TALLERES_TEMPORADA_INSCRIPCIONES" SET "activa" = false, "retiradoEn" = NOW() WHERE "_id" = $1`, [ins._id]);
      cuenta++;
    }
    await bitacora(client, h.tallerId, 'RETIRAR', { horarioId, academicaIds }, v.desde, actor);
    return cuenta;
  });
  return { retirados: n, vigenteDesde: v.desde };
}

export async function abrirSala(
  horarioId: string, o: { guiaId: string; cupo: number; trasladar?: string[] }, actor: Actor, permitirSobrecupo: boolean,
) {
  const h = await horarioConTaller(horarioId);
  const v = await exigirEventosDesdeVigencia(horarioId);
  if (!o.guiaId) throw new ValidationError('Asigna un guía a la nueva sala.');
  if (!Number.isInteger(Number(o.cupo)) || Number(o.cupo) <= 0) throw new ValidationError('El cupo de la sala es obligatorio.');
  const guia = await queryOne<{ _id: string; zoom: string | null; nombreCompleto: string }>(
    `SELECT "_id","zoom","nombreCompleto" FROM "GUIAS" WHERE "_id" = $1 AND "activo" = true`, [o.guiaId]);
  if (!guia) throw new ValidationError('El guía no existe o está inactivo.');

  // Fechas que tendrá la sala: las del horario desde el lunes (una por evento).
  const fechas = await queryMany<{ f: string; iso: string }>(
    `SELECT DISTINCT ((c."dia" AT TIME ZONE '${TZ}')::date)::text AS f,
            to_char(c."dia" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS iso
       FROM "CALENDARIO" c WHERE c."tallerHorarioId" = $1 AND c."dia" >= ${v.ts} ORDER BY 1`, [horarioId]);
  for (const f of fechas) {
    const ev = await CalendarioRepository.findAdvisorTimeConflicts(o.guiaId, f.iso, DURACION_MIN);
    if (ev.length) throw new ConflictError(`${guia.nombreCompleto} ya tiene ${ev[0].tipo || 'un evento'} que se cruza el ${f.f}.`);
    const adm = await AdminEventsRepository.findConflictsInAdminEvents([o.guiaId], f.iso, 1);
    if (adm.length) throw new ConflictError(`${guia.nombreCompleto} tiene un evento administrativo que se cruza el ${f.f}.`);
  }

  const salaId = nuevoId('tts');
  const moved = await withTransaction(async (client) => {
    const num = (await client.query(`SELECT COALESCE(MAX("numero"),0)+1 AS n FROM "TALLERES_TEMPORADA_SALAS" WHERE "horarioId" = $1`, [horarioId])).rows[0].n;
    await client.query(
      `INSERT INTO "TALLERES_TEMPORADA_SALAS" ("_id","horarioId","numero","guiaId","cupo","abiertaDesde") VALUES ($1,$2,$3,$4,$5,$6::date)`,
      [salaId, horarioId, num, o.guiaId, o.cupo, v.desde]);
    const tipo = String(h.tipo);
    for (const f of fechas) {
      await insertarEvento(client, {
        iso: f.iso, fecha: f.f, hora: h.hora, guiaId: o.guiaId, zoom: guia.zoom, tipo, tematica: h.tematica, cupo: Number(o.cupo),
        campaign: h.campaign, curso: h.curso, salon: h.salon, tallerId: h.tallerId, horarioId, salaId,
        temporada: h.temporada, etiqueta: h.temporada === 'INVIERNO' ? 'Invierno' : 'Verano',
      });
    }
    let n = 0;
    if (o.trasladar?.length) n = await moverTx(client, { horarioId, haciaSalaId: salaId, academicaIds: o.trasladar, v, actor, permitirSobrecupo });
    await bitacora(client, h.tallerId, 'ABRIR_SALA', { horarioId, salaId, guiaId: o.guiaId, cupo: o.cupo, trasladados: n }, v.desde, actor);
    return n;
  });
  return { salaId, trasladados: moved, vigenteDesde: v.desde };
}

export async function cerrarSala(salaId: string, actor: Actor) {
  const sala = await queryOne<any>(`SELECT * FROM "TALLERES_TEMPORADA_SALAS" WHERE "_id" = $1`, [salaId]);
  if (!sala) throw new NotFoundError('Sala', salaId);
  if (!sala.activa) throw new ValidationError('La sala ya está cerrada.');
  const h = await horarioConTaller(sala.horarioId);
  const v = await exigirEventosDesdeVigencia(sala.horarioId);
  const otras = await queryOne<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM "TALLERES_TEMPORADA_SALAS" WHERE "horarioId" = $1 AND "activa" = true AND "_id" <> $2`, [sala.horarioId, salaId]);
  if (!otras || otras.n === 0) throw new ValidationError('No se puede cerrar la única sala del horario.');
  await withTransaction(async (client) => {
    const vivos = (await client.query(
      `SELECT COUNT(*)::int AS n FROM "TALLERES_TEMPORADA_INSCRIPCIONES" WHERE "salaId" = $1 AND "activa" = true`, [salaId])).rows[0].n;
    if (vivos > 0) throw new ValidationError(`La sala tiene ${vivos} estudiante(s): reubícalos o retíralos antes de cerrarla.`);
    await client.query(`UPDATE "TALLERES_TEMPORADA_SALAS" SET "activa" = false, "cerradaDesde" = $2::date WHERE "_id" = $1`, [salaId, v.desde]);
    // Eventos desde el lunes: sin estudiantes (todos se movieron o se retiraron), sólo quedan agendamientos cancelados.
    const evs = (await client.query(
      `SELECT "_id" FROM "CALENDARIO" WHERE "tallerSalaId" = $1 AND "dia" >= ${v.ts}`, [salaId])).rows.map((r: any) => r._id);
    if (evs.length) {
      const activos = (await client.query(
        `SELECT COUNT(*)::int AS n FROM "ACADEMICA_BOOKINGS" WHERE ("eventoId" = ANY($1) OR "idEvento" = ANY($1)) AND "cancelo" = false`, [evs])).rows[0].n;
      if (activos > 0) throw new ValidationError('Hay agendamientos vivos en los eventos de la sala; no se puede cerrar.');
      await client.query(`DELETE FROM "ACADEMICA_BOOKINGS" WHERE "eventoId" = ANY($1) OR "idEvento" = ANY($1)`, [evs]);
      await client.query(`DELETE FROM "CALENDARIO" WHERE "_id" = ANY($1)`, [evs]);
    }
    await bitacora(client, h.tallerId, 'CERRAR_SALA', { horarioId: sala.horarioId, salaId, eventosQuitados: evs.length }, v.desde, actor);
  });
  return { vigenteDesde: v.desde };
}

// ───────────────────────── Estudiante ─────────────────────────

export interface AlumnoTaller {
  academicaId: string; numeroId: string; primerNombre: string; primerApellido: string;
  celular?: string; plataforma?: string; campaign: string; curso: string; salon: string;
}

const lista = (v: unknown) => String(v ?? '').split(',').map(up).filter(Boolean);
const esTodos = (v: unknown) => ['', 'TODOS'].includes(up(v));

/** ¿El taller es para este alumno? Campaña, curso y salón (comodín = abierto). */
export function tallerEsDelAlumno(t: { campaign: string; curso: string; salon: string }, al: { campaign: string; curso: string; salon: string }) {
  if (!esTodos(t.campaign) && !lista(t.campaign).includes(up(al.campaign))) return false;
  if (!lista(t.curso).includes(up(al.curso))) return false;
  if (!esTodos(t.salon) && !lista(t.salon).includes(up(al.salon))) return false;
  return true;
}

/** Talleres de temporada vigentes que el alumno puede ver, con sus horarios. */
export async function ofertaParaAlumno(al: AlumnoTaller) {
  const talleres = await queryMany<any>(`SELECT "_id","temporada","campaign","curso","salon" FROM "TALLERES_TEMPORADA" WHERE "activo" = true`);
  const propios = talleres.filter((t) => tallerEsDelAlumno(t, al));
  if (!propios.length) return [];
  const horarios = await queryMany<any>(
    `SELECT h."_id", h."tallerId", h."diaSemana", h."hora", h."tipo", h."tematica",
            (SELECT COUNT(DISTINCT c."dia")::int FROM "CALENDARIO" c WHERE c."tallerHorarioId" = h."_id" AND c."dia" > NOW()) AS "eventosPorComenzar",
            EXISTS (SELECT 1 FROM "TALLERES_TEMPORADA_INSCRIPCIONES" i WHERE i."horarioId" = h."_id" AND i."academicaId" = $2 AND i."activa") AS "inscrito",
            (SELECT COUNT(*)::int FROM "TALLERES_TEMPORADA_SALAS" s WHERE s."horarioId" = h."_id" AND s."activa" AND s."cerradaDesde" IS NULL) AS "salasAbiertas",
            (SELECT COUNT(*)::int FROM "TALLERES_TEMPORADA_SALAS" s WHERE s."horarioId" = h."_id" AND s."activa" AND s."cerradaDesde" IS NULL
               AND (SELECT COUNT(*) FROM "TALLERES_TEMPORADA_INSCRIPCIONES" i WHERE i."salaId" = s."_id" AND i."activa") < s."cupo") AS "salasConCupo",
            (SELECT g."nombreCompleto" FROM "TALLERES_TEMPORADA_SALAS" s JOIN "GUIAS" g ON g."_id" = s."guiaId"
              WHERE s."horarioId" = h."_id" AND s."activa" AND s."cerradaDesde" IS NULL ORDER BY s."numero" LIMIT 1) AS "guiaNombre"
       FROM "TALLERES_TEMPORADA_HORARIOS" h WHERE h."tallerId" = ANY($1) ORDER BY h."diaSemana", h."hora"`,
    [propios.map((t) => t._id), al.academicaId]);
  return horarios
    .filter((h) => h.eventosPorComenzar > 0)        // abierto mientras le quede algún evento por comenzar
    .map((h) => {
      const t = propios.find((x) => x._id === h.tallerId);
      return {
        horarioId: h._id, tallerId: h.tallerId, temporada: t.temporada, diaSemana: h.diaSemana, dia: NOMBRE_DIA[h.diaSemana], hora: h.hora,
        tipo: h.tipo, tematica: h.tematica, eventosPorComenzar: h.eventosPorComenzar, inscrito: h.inscrito,
        lleno: h.salasConCupo === 0,
        // Varias salas: se muestra una sola vez y sin guía.
        guiaNombre: h.salasAbiertas === 1 ? h.guiaNombre : null,
      };
    });
}

export async function inscribirAlumno(al: AlumnoTaller, horarioIds: string[]) {
  if (!horarioIds?.length) throw new ValidationError('Elige al menos un horario.');
  const unicos = Array.from(new Set(horarioIds)).sort();

  // Cuenta inactiva no agenda (misma regla que bookEvent).
  const inact = await queryOne<{ inactivo: boolean }>(
    `SELECT (COALESCE((SELECT a."estadoInactivo"::boolean FROM "ACADEMICA" a WHERE a."_id" = $1 LIMIT 1), false)
          OR COALESCE((SELECT p."estadoInactivo" FROM "PEOPLE" p WHERE p."numeroId" = $2 AND p."tipoUsuario" = 'BENEFICIARIO'
                        ORDER BY p."estadoInactivo" DESC NULLS LAST LIMIT 1), false)) AS inactivo`, [al.academicaId, al.numeroId || '']);
  if (inact?.inactivo) throw new ForbiddenError('Tu cuenta está inactiva. No puedes agendar clases. Por favor contacta al Área de Servicio.');

  // El alcance se valida SIEMPRE en el servidor.
  const hs = await queryMany<any>(
    `SELECT h."_id", h."hora", h."diaSemana", t."campaign", t."curso", t."salon", t."activo"
       FROM "TALLERES_TEMPORADA_HORARIOS" h JOIN "TALLERES_TEMPORADA" t ON t."_id" = h."tallerId" WHERE h."_id" = ANY($1)`, [unicos]);
  if (hs.length !== unicos.length) throw new NotFoundError('Horario', unicos.join(','));
  for (const h of hs) {
    if (!h.activo || !tallerEsDelAlumno(h, al)) throw new ForbiddenError('Este taller no es para tu grupo. Consulta con el Área Académica.');
  }

  const creadas: string[] = [];
  await withTransaction(async (client) => {
    for (const hid of unicos) {
      // Serializa a quienes toman el último cupo del horario.
      await client.query(`SELECT 1 FROM "TALLERES_TEMPORADA_HORARIOS" WHERE "_id" = $1 FOR UPDATE`, [hid]);
      const salas = (await client.query(
        `SELECT s."_id", s."numero", s."cupo",
                (SELECT COUNT(*)::int FROM "TALLERES_TEMPORADA_INSCRIPCIONES" i WHERE i."salaId" = s."_id" AND i."activa") AS "inscritos",
                (SELECT COUNT(*)::int FROM "CALENDARIO" c WHERE c."tallerSalaId" = s."_id" AND c."dia" > NOW()) AS "porComenzar"
           FROM "TALLERES_TEMPORADA_SALAS" s WHERE s."horarioId" = $1 AND s."activa" AND s."cerradaDesde" IS NULL`, [hid])).rows;
      if (!salas.some((s: any) => s.porComenzar > 0)) throw new ValidationError('Este horario ya no tiene eventos por comenzar.');
      const ya = (await client.query(
        `SELECT 1 FROM "TALLERES_TEMPORADA_INSCRIPCIONES" WHERE "horarioId" = $1 AND "academicaId" = $2 AND "activa" = true`, [hid, al.academicaId])).rows[0];
      if (ya) throw new ConflictError('Ya estás inscrito en este horario.');
      const elegible = salas.filter((s: any) => s.inscritos < s.cupo && s.porComenzar > 0)
        .sort((a: any, b: any) => a.inscritos - b.inscritos || a.numero - b.numero)[0];
      if (!elegible) throw new ConflictError('Este horario está lleno. Consulta con el Área Académica.');

      // Cruce con otro taller del alumno (las sesiones sí se permiten, como en bookEvent).
      const evs = (await client.query(`SELECT "dia" FROM "CALENDARIO" WHERE "tallerSalaId" = $1 AND "dia" > NOW() ORDER BY "dia"`, [elegible._id])).rows;
      for (const e of evs) {
        const ini = new Date(e.dia);
        const fin = new Date(ini.getTime() + DURACION_MIN * 60_000);
        const c = await BookingRepository.findScheduleConflict(al.academicaId, ini.toISOString(), fin.toISOString(), 'CLUB');
        if (c) throw new ConflictError(`Ya tienes un taller agendado que se cruza con este horario${c.nombreEvento ? ` (${c.nombreEvento})` : ''}.`);
      }

      const inscId = nuevoId('tti');
      try {
        await client.query(
          `INSERT INTO "TALLERES_TEMPORADA_INSCRIPCIONES" ("_id","horarioId","salaId","academicaId") VALUES ($1,$2,$3,$4)`,
          [inscId, hid, elegible._id, al.academicaId]);
      } catch (e: any) {
        if (e?.code === '23505') throw new ConflictError('Ya estás inscrito en este horario.');
        throw e;
      }
      const b = await agendarEnSala(client, {
        inscripcionId: inscId, academicaId: al.academicaId, salaId: elegible._id, desdeSql: 'NOW()',
        origen: 'PANEL_EST', agendadoPor: `${al.primerNombre} ${al.primerApellido}`.trim(),
      });
      creadas.push(...b);
    }
  });
  return { inscritos: unicos.length, agendamientos: creadas.length, primerBookingId: creadas[0] || null };
}

/** Días (hora de Chile) con un evento por comenzar de esos horarios, con su temporada: pinta el selector de fecha del alumno. */
export async function diasDeHorarios(horarioIds: string[]): Promise<Array<{ fecha: string; temporada: string }>> {
  if (!horarioIds.length) return [];
  return queryMany<{ fecha: string; temporada: string }>(
    `SELECT DISTINCT ((c."dia" AT TIME ZONE '${TZ}')::date)::text AS "fecha", c."temporada"
       FROM "CALENDARIO" c WHERE c."tallerHorarioId" = ANY($1) AND c."dia" > NOW() ORDER BY 1`, [horarioIds]);
}
