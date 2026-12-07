import 'server-only';
import { query, withTransaction } from '@/lib/postgres';
import type { PoolClient } from 'pg';
import { randomUUID } from 'crypto';
import { ValidationError } from '@/lib/errors';
import { bookingConRegistroSql } from '@/lib/booking-registro';
import { AdvisorEventLogRepository } from '@/repositories/advisor-event-log.repository';
import { ids } from '@/lib/id-generator';
import { recolocarCursoDesdeHoy } from './cursos-campaign-eventos.service';
import { esAprobadoSql } from '@/lib/estados';

/**
 * Suspender Sesiones (Académico › Sesiones › Suspende Sesión).
 *
 * Suspende un día-clase de un curso/salón: ese día NO se dicta y la sesión se
 * corre al FINAL del curso, para TODOS los alumnos de ese salón (el nº total de
 * clases se conserva).
 *
 * Mecánica: la fecha se registra en CURSOS_SUSPENSIONES y el generador de eventos
 * la descuenta igual que a un festivo de Chile; después se recoloca el curso SÓLO
 * DE HOY EN ADELANTE y por diferencia (`recolocarCursoDesdeHoy`): se borra la clase
 * suspendida, se crea una al final y el resto no se toca (mismo id, asistencia,
 * rúbrica, cierre). Antes se regeneraba el curso entero, que perdía todo lo que no
 * fuera la asistencia. Por eso sólo se suspenden o reactivan clases que aún no
 * empiezan — salvo con el permiso SUSPENDER_SESIONES.PASADAS (dic-2026): una clase
 * ya pasada que NO se dictó (sin registro, sin cerrar) se borra explícitamente
 * (`borrarClasePasada`) y la recolocación agrega la sesión al final. NO se toca
 * CURSOS_CAMPAIGN.finalCurso: es la ventana nominal con la que se cuenta el nº de
 * sesiones — si se extendiera, cada regeneración añadiría una sesión de más. El
 * fin real del curso es la fecha del último evento (`ultimaSesion`).
 */

const TZ = 'America/Santiago';
const hoyChile = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());

export interface SesionFiltro {
  guias?: string[];      // GUIAS._id — vacío = todas
  cursos?: string[];     // tipoCurso — vacío = todos
  salones?: string[];    // CURSOS_CAMPAIGN._id (el salón identifica al curso) — vacío = todos
  campaign?: string | null;
  fecha?: string | null;      // YYYY-MM-DD — un día puntual
  fechaHasta?: string | null; // opcional: rango
}

export interface SesionRow {
  eventoId: string;
  cursoCampaignId: string;
  campaign: string;
  tipoCurso: string;
  salon: string | null;
  horarioCurso: string;
  guiaId: string | null;
  guiaNombre: string | null;
  fecha: string;      // YYYY-MM-DD
  hora: string;       // HH:MM
  nivel: string | null;
  step: string | null;
  inscritos: number;
  /** Asistencia ya marcada en esa sesión: suspenderla la borraría. */
  conAsistencia: number;
  /** La clase ya empezó o se dictó: no se puede suspender (sólo se recoloca de hoy en adelante). */
  yaEmpezo: boolean;
}

function inClause(vals: string[] | undefined, col: string, params: any[]): string {
  if (!vals || vals.length === 0) return '';
  params.push(vals);
  return ` AND ${col} = ANY($${params.length})`;
}

/** Sesiones futuras que cumplen el filtro. */
export async function listarSesiones(f: SesionFiltro): Promise<SesionRow[]> {
  const params: any[] = [];
  let sql = `
    SELECT c."_id" AS "eventoId", c."cursoCampaignId",
           cc."campaign", cc."tipoCurso", cc."salon", cc."horarioCurso", cc."guia" AS "guiaId",
           g."nombreCompleto" AS "guiaNombre",
           (c."dia" AT TIME ZONE 'America/Santiago')::date::text AS "fecha",
           TO_CHAR(c."dia" AT TIME ZONE 'America/Santiago', 'HH24:MI') AS "hora",
           c."nivel", c."step", COALESCE(c."inscritos",0)::int AS "inscritos",
           (SELECT COUNT(*)::int FROM "ACADEMICA_BOOKINGS" b
             WHERE (b."eventoId" = c."_id" OR b."idEvento" = c."_id")
               AND (b."asistio" = true OR b."asistencia" = true OR b."calificacion" IS NOT NULL)
           ) AS "conAsistencia",
           (c."dia" < NOW()) AS "yaEmpezo"
    FROM "CALENDARIO" c
    JOIN "CURSOS_CAMPAIGN" cc ON cc."_id" = c."cursoCampaignId"
    LEFT JOIN "GUIAS" g ON g."_id" = cc."guia"
    WHERE c."cursoCampaignId" IS NOT NULL AND cc."activa" = true`;

  sql += inClause(f.guias, 'cc."guia"', params);
  sql += inClause(f.cursos, 'cc."tipoCurso"', params);
  sql += inClause(f.salones, 'cc."_id"', params);
  if (f.campaign) { params.push(f.campaign); sql += ` AND cc."campaign" = $${params.length}`; }
  if (f.fecha) {
    params.push(f.fecha);
    if (f.fechaHasta) {
      params.push(f.fechaHasta);
      sql += ` AND (c."dia" AT TIME ZONE 'America/Santiago')::date BETWEEN $${params.length - 1}::date AND $${params.length}::date`;
    } else {
      sql += ` AND (c."dia" AT TIME ZONE 'America/Santiago')::date = $${params.length}::date`;
    }
  }
  sql += ` ORDER BY c."dia", cc."tipoCurso", cc."salon" LIMIT 500`;

  const r = await query<SesionRow>(sql, params);
  return r.rows;
}

export interface SuspensionItem { cursoCampaignId: string; fecha: string }

export interface CambioCurso {
  cursoCampaignId: string;
  curso: string;
  fechasSuspendidas: string[];
  ultimaSesionAntes: string | null;
  ultimaSesionDespues: string | null;
  sesionesAntes: number;
  sesionesDespues: number;
  alumnos: number;
  /** Clases que debían moverse pero ya tienen registro: se dejan en su fecha. */
  conRegistro?: number;
  error?: string;
}

/** Última fecha de clase y nº de eventos de un curso (fin REAL del curso). */
async function resumenCurso(cursoId: string): Promise<{ ultima: string | null; total: number }> {
  const r = await query<{ ultima: string | null; total: number }>(
    `SELECT MAX((c."dia" AT TIME ZONE 'America/Santiago')::date)::text AS "ultima",
            COUNT(*)::int AS "total"
     FROM "CALENDARIO" c WHERE c."cursoCampaignId" = $1`,
    [cursoId]
  );
  return { ultima: r.rows[0]?.ultima ?? null, total: r.rows[0]?.total ?? 0 };
}

/**
 * Vista previa (sin escribir): qué pasaría al suspender esas fechas.
 * Alimenta el modal de confirmación.
 */
export async function previsualizar(items: SuspensionItem[]): Promise<CambioCurso[]> {
  const porCurso = agruparPorCurso(items);
  const out: CambioCurso[] = [];
  for (const [cursoId, fechas] of Array.from(porCurso.entries())) {
    const info = await query<any>(
      `SELECT "campaign","tipoCurso","salon" FROM "CURSOS_CAMPAIGN" WHERE "_id" = $1`, [cursoId]
    );
    const c = info.rows[0];
    const antes = await resumenCurso(cursoId);
    const alumnos = await query<{ n: number }>(
      `SELECT COUNT(DISTINCT p."_id")::int AS n FROM "PEOPLE" p
       JOIN "CURSOS_CAMPAIGN" cc ON cc."campaign" = p."campaign" AND cc."tipoCurso" = p."tipoCurso" AND cc."horarioCurso" = p."horarioCurso" AND cc."salon" IS NOT DISTINCT FROM p."salon"
       WHERE cc."_id" = $1 AND p."tipoUsuario" = 'BENEFICIARIO' AND ${esAprobadoSql('p."aprobacion"')}`,
      [cursoId]
    );
    out.push({
      cursoCampaignId: cursoId,
      curso: c ? `${c.campaign} · ${c.tipoCurso} · Salón ${c.salon || '—'}` : cursoId,
      fechasSuspendidas: fechas,
      ultimaSesionAntes: antes.ultima,
      // Se corre una sesión al final por cada fecha suspendida; la fecha exacta la
      // decide el generador (salta festivos y otras suspensiones), así que aquí se
      // reporta el conteo y el "antes". El "después" real se devuelve al aplicar.
      ultimaSesionDespues: null,
      sesionesAntes: antes.total,
      sesionesDespues: antes.total, // el total se conserva: la sesión se corre, no se pierde
      alumnos: alumnos.rows[0]?.n ?? 0,
    });
  }
  return out;
}

function agruparPorCurso(items: SuspensionItem[]): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const it of items) {
    const f = String(it.fecha).slice(0, 10);
    const arr = m.get(it.cursoCampaignId) || [];
    if (!arr.includes(f)) arr.push(f);
    m.set(it.cursoCampaignId, arr);
  }
  for (const arr of Array.from(m.values())) arr.sort();
  return m;
}

/**
 * Suspende las fechas indicadas y regenera cada curso afectado.
 * Devuelve el cambio real por curso (última sesión antes → después).
 */
interface PasadaRow {
  _id: string;
  advisor: string | null;
  dia: any;
  hora: string | null;
  tipo: string | null;
  nivel: string | null;
  step: string | null;
  titulo: string | null;
  tituloONivel: string | null;
  sesionCerrada: boolean | null;
  cursoNombre: string;
  fechaLocal: string;
  conRegistro: boolean;
}

/**
 * Borra una clase YA PASADA que no se dictó: deja copia en PURGE_LOG, la registra
 * como 'Suspended' en el Control de Horas del guía (como al eliminar un evento) y
 * borra sus agendamientos y el evento. Dentro de la transacción de la suspensión.
 */
async function borrarClasePasada(
  client: PoolClient, ev: PasadaRow, motivo: string,
  actor: { email?: string | null; nombre?: string | null },
) {
  // Se vuelve a comprobar con el evento bloqueado: entre la validación y aquí el
  // guía pudo marcar asistencia.
  const lock = await client.query(`SELECT "sesionCerrada" FROM "CALENDARIO" WHERE "_id" = $1 FOR UPDATE`, [ev._id]);
  if (!lock.rows[0]) return;
  const bookings = (await client.query(
    `SELECT b.*, ${bookingConRegistroSql('b')} AS "__registro" FROM "ACADEMICA_BOOKINGS" b
      WHERE b."eventoId" = $1 OR b."idEvento" = $1`, [ev._id])).rows;
  if (lock.rows[0].sesionCerrada === true || bookings.some((b: any) => b.__registro)) {
    throw new ValidationError(`${ev.cursoNombre} (${ev.fechaLocal}): la clase ya tiene registro o está cerrada; no se suspende.`);
  }
  const { cursoNombre, fechaLocal, conRegistro, ...evento } = ev;
  await client.query(
    `INSERT INTO "PURGE_LOG" ("_id","tipoPurga","contrato","titularId","titularNombre","snapshot","motivo",
                              "realizadoPor","realizadoPorNombre","ip","userAgent","filasBorradas")
     VALUES ($1,'SUSPENSION_SESION_PASADA',NULL,NULL,$2,$3::jsonb,$4,$5,$6,NULL,NULL,$7::jsonb)`,
    [randomUUID(), `${cursoNombre} · ${fechaLocal}`,
     JSON.stringify({ evento, bookings: bookings.map(({ __registro, ...b }: any) => b) }),
     motivo, actor.email || null, actor.nombre || null,
     JSON.stringify({ CALENDARIO: 1, ACADEMICA_BOOKINGS: bookings.length })]);
  if (ev.advisor) {
    await AdvisorEventLogRepository.insert({
      advisorId: ev.advisor, eventoId: ev._id, estado: 'Suspended',
      fechaEvento: ev.dia, horaInicio: ev.hora as any, tipo: ev.tipo as any, nivel: ev.nivel as any,
      step: ev.step as any, tituloEvento: (ev.tituloONivel || ev.titulo) as any,
      horaFin: null, observaciones: null,
      canceladoPor: actor.email || 'system', motivoTransicion: `[Suspende Sesión] ${motivo}`,
    } as any, client);
  }
  await client.query(`DELETE FROM "ACADEMICA_BOOKINGS" WHERE "eventoId" = $1 OR "idEvento" = $1`, [ev._id]);
  await client.query(`DELETE FROM "CALENDARIO" WHERE "_id" = $1`, [ev._id]);
}

export async function suspender(
  items: SuspensionItem[],
  motivo: string,
  actor: { email?: string | null; nombre?: string | null },
  /** Con el permiso SUSPENDER_SESIONES.PASADAS (o SUPER_ADMIN/ADMIN). */
  opts: { permitirPasadas?: boolean } = {},
): Promise<CambioCurso[]> {
  if (!items?.length) throw new ValidationError('No hay sesiones seleccionadas');
  if (!motivo || !motivo.trim()) throw new ValidationError('El motivo es obligatorio');

  const porCurso = agruparPorCurso(items);
  const out: CambioCurso[] = [];

  // Clases que ya empezaron. Sin el permiso de pasadas se rechazan (recolocar sólo
  // trabaja de hoy en adelante). Con él, se aceptan SÓLO si no se dictaron: sin
  // asistencia ni registro y sin cerrar — una clase dictada es historia.
  const pasadas = new Map<string, PasadaRow[]>();   // cursoId → eventos ya iniciados
  const yaIniciadas: string[] = [];
  const conHistoria: string[] = [];
  for (const [cursoId, fechas] of Array.from(porCurso.entries())) {
    const r = await query<PasadaRow>(
      `SELECT c.*, cc."campaign" || ' · ' || cc."tipoCurso" || ' · Salón ' || COALESCE(cc."salon",'—') AS "cursoNombre",
              ((c."dia" AT TIME ZONE '${TZ}')::date)::text AS "fechaLocal",
              EXISTS (SELECT 1 FROM "ACADEMICA_BOOKINGS" b
                       WHERE (b."eventoId" = c."_id" OR b."idEvento" = c."_id") AND ${bookingConRegistroSql('b')}) AS "conRegistro"
         FROM "CALENDARIO" c JOIN "CURSOS_CAMPAIGN" cc ON cc."_id" = c."cursoCampaignId"
        WHERE c."cursoCampaignId" = $1 AND c."dia" < NOW()
          AND UPPER(COALESCE(c."tipo",'SESSION')) = 'SESSION'
          AND ((c."dia" AT TIME ZONE '${TZ}')::date)::text = ANY($2::text[])`, [cursoId, fechas]);
    if (r.rows.length) pasadas.set(cursoId, r.rows);
    for (const x of r.rows) {
      yaIniciadas.push(`${x.cursoNombre} (${x.fechaLocal})`);
      if (x.conRegistro || x.sesionCerrada === true) conHistoria.push(`${x.cursoNombre} (${x.fechaLocal})`);
    }
  }
  const lista = (a: string[]) => a.slice(0, 6).join(', ') + (a.length > 6 ? ` y ${a.length - 6} más` : '');
  if (yaIniciadas.length && !opts.permitirPasadas) {
    throw new ValidationError(
      `No se puede suspender una clase que ya empezó o ya se dictó: ${lista(yaIniciadas)}. Quítalas de la selección.`);
  }
  // Al suspender, las lecciones de las clases POSTERIORES se recorren un lugar. Si
  // después de la clase pasada ya se dictaron otras, éstas cambiarían de lección con
  // su asistencia ya registrada: no se permite. Sólo la última clase pasada (o un
  // bloque de pasadas sin clases dictadas entre medio).
  const dictadasDespues: string[] = [];
  for (const [cursoId, evs] of Array.from(pasadas.entries())) {
    const primera = evs.map(e => e.fechaLocal).sort()[0];
    const r = await query<{ cursoNombre: string; fechaLocal: string }>(
      `SELECT cc."campaign" || ' · ' || cc."tipoCurso" || ' · Salón ' || COALESCE(cc."salon",'—') AS "cursoNombre",
              ((c."dia" AT TIME ZONE '${TZ}')::date)::text AS "fechaLocal"
         FROM "CALENDARIO" c JOIN "CURSOS_CAMPAIGN" cc ON cc."_id" = c."cursoCampaignId"
        WHERE c."cursoCampaignId" = $1 AND c."dia" < NOW()
          AND UPPER(COALESCE(c."tipo",'SESSION')) = 'SESSION'
          AND ((c."dia" AT TIME ZONE '${TZ}')::date) > $2::date
          AND NOT (((c."dia" AT TIME ZONE '${TZ}')::date)::text = ANY($3::text[]))
          AND (c."sesionCerrada" = true OR EXISTS (
                SELECT 1 FROM "ACADEMICA_BOOKINGS" b
                 WHERE (b."eventoId" = c."_id" OR b."idEvento" = c."_id") AND ${bookingConRegistroSql('b')}))
        ORDER BY c."dia"`, [cursoId, primera, porCurso.get(cursoId) || []]);
    if (r.rows.length) {
      dictadasDespues.push(`${evs[0].cursoNombre}: ${evs.map(e => e.fechaLocal).sort().join(', ')} — después ya se dictó ${r.rows.map(x => x.fechaLocal).join(', ')}`);
    }
  }
  if (dictadasDespues.length) {
    throw new ValidationError(
      `No se puede suspender una clase pasada si después ya se dictaron otras: sus lecciones se recorrerían y su asistencia quedaría con otra lección. ` +
      `${lista(dictadasDespues)}. Para reponer esa clase, agenda una Recuperación.`);
  }
  if (conHistoria.length) {
    throw new ValidationError(
      `Estas clases ya tienen asistencia o registro, o están cerradas — se dictaron y no se suspenden: ${lista(conHistoria)}. ` +
      `Si no se dictaron, limpia primero esos registros.`);
  }

  for (const [cursoId, fechas] of Array.from(porCurso.entries())) {
    const info = await query<any>(
      `SELECT "campaign","tipoCurso","salon" FROM "CURSOS_CAMPAIGN" WHERE "_id" = $1`, [cursoId]
    );
    const c = info.rows[0];
    const nombre = c ? `${c.campaign} · ${c.tipoCurso} · Salón ${c.salon || '—'}` : cursoId;
    const antes = await resumenCurso(cursoId);

    try {
      // La suspensión y el borrado de las clases pasadas van juntos: si algo falla,
      // la clase sigue en su fecha y no queda una suspensión a medias.
      await withTransaction(async (client) => {
        for (const f of fechas) {
          await client.query(
            `INSERT INTO "CURSOS_SUSPENSIONES" ("_id","cursoCampaignId","fecha","motivo","realizadoPor","realizadoPorNombre","_createdDate")
             VALUES ($1,$2,$3::date,$4,$5,$6,NOW())
             ON CONFLICT ("cursoCampaignId","fecha") DO NOTHING`,
            [ids.event(), cursoId, f, motivo.trim(), actor.email || null, actor.nombre || null]
          );
        }
        for (const ev of pasadas.get(cursoId) || []) {
          await borrarClasePasada(client, ev, motivo.trim(), actor);
        }
      });
      // Recoloca de hoy en adelante: agrega al final la sesión que falta y vuelve a
      // repartir las lecciones (la que no se dio pasa a la clase siguiente).
      const regen = await recolocarCursoDesdeHoy(cursoId);
      const despues = await resumenCurso(cursoId);
      out.push({
        cursoCampaignId: cursoId, curso: nombre, fechasSuspendidas: fechas,
        ultimaSesionAntes: antes.ultima, ultimaSesionDespues: despues.ultima,
        sesionesAntes: antes.total, sesionesDespues: despues.total,
        alumnos: regen.alumnos,
        conRegistro: regen.conRegistro,
      });
    } catch (err: any) {
      out.push({
        cursoCampaignId: cursoId, curso: nombre, fechasSuspendidas: fechas,
        ultimaSesionAntes: antes.ultima, ultimaSesionDespues: null,
        sesionesAntes: antes.total, sesionesDespues: antes.total, alumnos: 0,
        error: err?.message || String(err),
      });
    }
  }
  return out;
}

/** Revierte una suspensión: la fecha vuelve a dictarse y el curso se regenera. */
export async function reactivar(cursoCampaignId: string, fecha: string): Promise<CambioCurso> {
  const info = await query<any>(
    `SELECT "campaign","tipoCurso","salon" FROM "CURSOS_CAMPAIGN" WHERE "_id" = $1`, [cursoCampaignId]
  );
  const c = info.rows[0];
  const f = String(fecha).slice(0, 10);
  // Una fecha ya pasada no se puede volver a dictar: recolocar no crea clases hacia
  // atrás, así que reactivarla sólo quitaría una sesión del final del curso.
  if (f < hoyChile()) {
    throw new ValidationError(`El ${f} ya pasó: no se puede reactivar. Si hay que reponer esa clase, agenda una Recuperación.`);
  }
  const antes = await resumenCurso(cursoCampaignId);
  await query(
    `DELETE FROM "CURSOS_SUSPENSIONES" WHERE "cursoCampaignId" = $1 AND "fecha" = $2::date`,
    [cursoCampaignId, String(fecha).slice(0, 10)]
  );
  const regen = await recolocarCursoDesdeHoy(cursoCampaignId);
  const despues = await resumenCurso(cursoCampaignId);
  return {
    cursoCampaignId,
    curso: c ? `${c.campaign} · ${c.tipoCurso} · Salón ${c.salon || '—'}` : cursoCampaignId,
    fechasSuspendidas: [String(fecha).slice(0, 10)],
    ultimaSesionAntes: antes.ultima, ultimaSesionDespues: despues.ultima,
    sesionesAntes: antes.total, sesionesDespues: despues.total,
    alumnos: regen.alumnos,
    conRegistro: regen.conRegistro,
  };
}

export interface SuspensionRegistrada {
  _id: string;
  cursoCampaignId: string;
  curso: string;
  fecha: string;
  motivo: string;
  realizadoPorNombre: string | null;
  realizadoPor: string | null;
  _createdDate: string;
}

/** Suspensiones ya registradas (para la tabla inferior de la página). */
export async function listarSuspensiones(campaign?: string | null): Promise<SuspensionRegistrada[]> {
  const params: any[] = [];
  let sql = `
    SELECT s."_id", s."cursoCampaignId", s."fecha"::text AS "fecha", s."motivo",
           s."realizadoPor", s."realizadoPorNombre", s."_createdDate"::text AS "_createdDate",
           (cc."campaign" || ' · ' || cc."tipoCurso" || ' · Salón ' || COALESCE(cc."salon",'—')) AS "curso"
    FROM "CURSOS_SUSPENSIONES" s
    JOIN "CURSOS_CAMPAIGN" cc ON cc."_id" = s."cursoCampaignId"`;
  if (campaign) { params.push(campaign); sql += ` WHERE cc."campaign" = $${params.length}`; }
  sql += ` ORDER BY s."fecha" DESC, cc."tipoCurso" LIMIT 500`;
  const r = await query<SuspensionRegistrada>(sql, params);
  return r.rows;
}
