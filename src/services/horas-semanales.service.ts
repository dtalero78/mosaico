import 'server-only';
import crypto from 'crypto';
import { query } from '@/lib/postgres';
import { ValidationError } from '@/lib/errors';
import { AdminEventsRepository } from '@/repositories/admin-events.repository';
import { ADMIN_EVENT_TIPO_ASIGNACION } from '@/lib/admin-event-window';
import { horasPorCursos, esLunes, esDomingo, sumarDias, semanasEntre, MAX_CURSOS_TABLA } from '@/lib/horas-semanales';
import { hoyEnChile, lunesDeSemanaChile } from '@/lib/reporte-academico-ventana';

/**
 * Asignación semanal automática de horas administrativas + vacaciones de guías.
 *
 * Reglas (acordadas con Coordinación Académica):
 *  - Un CURSO es un salón (fila de CURSOS_CAMPAIGN) del guía titular que está activo,
 *    ya empezó, no ha terminado, no es IMPULSA, tuvo al menos una clase esa semana
 *    **y tiene al menos un alumno activo** (sin prejurídico/jurídico/castigada y sin
 *    la marca «no continúa / no reportar asistencia»).
 *  - Tabla: 1–3 cursos → 1 h · 4–6 → 2 h · 7–10 → 3 h.
 *  - Sólo recibe horas quien cerró TODOS los informes académicos de esos salones
 *    **hasta el domingo 23:59 (Chile)**. Lo que se cierra después —aunque lo cierre
 *    o autorice Coordinación— no recupera la semana.
 *  - Vacaciones: la programa Académico por semanas completas (lunes a domingo); cada
 *    semana vale `cursos` horas (cursos × 2 h ÷ 2) y SUSPENDE la tabla y la exigencia
 *    de informes para ese guía esa semana.
 *  - Las horas se registran como ASIGNACION el VIERNES de la semana a las 08:00
 *    (Chile), sin chequeo de choques.
 */

export interface CursoSemana {
  cursoId: string;
  campaign: string;
  tipoCurso: string;
  salon: string | null;
  alumnos: number;
  cierre: string | null;
  aTiempo: boolean;
}
export interface GuiaSemana {
  advisorId: string;
  guia: string;
  cursos: CursoSemana[];
  horas: number;
  sinCerrar: CursoSemana[];
  tarde: CursoSemana[];
}

const TZ = 'America/Santiago';

/** Evalúa la semana (lunes AAAA-MM-DD): cursos por guía y estado de sus informes. */
export async function evaluarSemana(lunes: string): Promise<GuiaSemana[]> {
  const { rows } = await query<any>(
    `WITH sem AS (
       SELECT ($1::date)::timestamp AT TIME ZONE '${TZ}' AS ini,
              ($1::date + 7)::timestamp AT TIME ZONE '${TZ}' AS fin
     ),
     cursos AS (
       SELECT cc."_id", cc."guia", cc."campaign", cc."tipoCurso", cc."horarioCurso", cc."salon",
              (SELECT COUNT(*) FROM "CALENDARIO" e, sem
                WHERE e."cursoCampaignId" = cc."_id" AND e."dia" >= sem.ini AND e."dia" < sem.fin) AS clases
         FROM "CURSOS_CAMPAIGN" cc
        WHERE cc."activa" = true AND cc."guia" IS NOT NULL
          AND UPPER(cc."tipoCurso") <> 'IMPULSA'
          AND cc."inicioCurso" <= $1::date + 6
          AND cc."finalCurso" >= $1::date
     ),
     alumnos AS (
       SELECT cu."_id" AS curso_id, COUNT(p."_id") AS n
         FROM cursos cu
         JOIN "PEOPLE" p ON p."tipoUsuario" = 'BENEFICIARIO'
              AND p."campaign" = cu."campaign" AND p."tipoCurso" = cu."tipoCurso"
              AND p."horarioCurso" = cu."horarioCurso"
              AND COALESCE(p."salon",'') = COALESCE(cu."salon",'')
        WHERE COALESCE(p."contrato",'') NOT LIKE 'PRB-%'
          AND p."estadoInactivo" IS NOT TRUE
          AND p."fechaOnHold" IS NULL
          AND p."cupoLiberado" IS NOT TRUE
          AND p."cupoConfirmado" IS TRUE
          AND NOT EXISTS (SELECT 1 FROM "ACADEMICA" ac JOIN "CASOS_ATENCION" ca ON ca."academicaId" = ac."_id"
                           WHERE ac."numeroId" = p."numeroId" AND ca."noContinua" IS TRUE)
          AND NOT EXISTS (SELECT 1 FROM "PEOPLE" t
                           WHERE t."contrato" = p."contrato" AND t."tipoUsuario" = 'TITULAR'
                             AND LOWER(TRIM(COALESCE(t."aprobacion",''))) IN ('devuelto','rechazado','retractado','contrato nulo'))
          AND NOT EXISTS (SELECT 1 FROM "PEOPLE" t JOIN "PAGOS_TITULARES" pt ON pt."idPeople" = t."_id" AND pt."numCuota" = 0
                           WHERE t."contrato" = p."contrato" AND t."tipoUsuario" = 'TITULAR'
                             AND LOWER(COALESCE(pt."tipoCartera",'')) IN ('prejuridico','juridico','castigada'))
        GROUP BY cu."_id"
     )
     SELECT cu."_id" AS "cursoId", cu."guia" AS "advisorId", g."nombreCompleto" AS guia,
            cu."campaign", cu."tipoCurso", cu."salon", COALESCE(a.n,0)::int AS alumnos,
            rc."estado" AS cierre,
            (COALESCE(rc."cerradoGuiaEn", rc."cerradoAdminEn") < ($1::date + 7)::timestamp AT TIME ZONE '${TZ}') AS "aTiempo"
       FROM cursos cu
       JOIN "GUIAS" g ON g."_id" = cu."guia"
       JOIN alumnos a ON a.curso_id = cu."_id"
       LEFT JOIN "REPORTE_ACADEMICO_CIERRE" rc
              ON rc."campaign" = cu."campaign" AND rc."curso" = cu."tipoCurso"
             AND COALESCE(rc."salon",'') = COALESCE(cu."salon",'') AND rc."semanaInicio" = $1::date
      WHERE cu.clases > 0
      ORDER BY g."nombreCompleto", cu."campaign", cu."tipoCurso", cu."salon"`,
    [lunes],
  );

  const mapa = new Map<string, GuiaSemana>();
  for (const r of rows) {
    let g = mapa.get(r.advisorId);
    if (!g) { g = { advisorId: r.advisorId, guia: r.guia, cursos: [], horas: 0, sinCerrar: [], tarde: [] }; mapa.set(r.advisorId, g); }
    const c: CursoSemana = {
      cursoId: r.cursoId, campaign: r.campaign, tipoCurso: r.tipoCurso, salon: r.salon,
      alumnos: Number(r.alumnos), cierre: r.cierre, aTiempo: r.aTiempo === true,
    };
    g.cursos.push(c);
    if (!c.cierre) g.sinCerrar.push(c);
    else if (!c.aTiempo) g.tarde.push(c);
  }
  const out = Array.from(mapa.values());
  out.forEach(g => { g.horas = horasPorCursos(g.cursos.length); });
  return out;
}

/** Viernes de la semana a las 08:00 de Chile, como instante ISO. */
async function viernes8(lunes: string): Promise<string> {
  const { rows } = await query<any>(
    `SELECT to_char((($1::date + 4)::timestamp + interval '8 hours') AT TIME ZONE '${TZ}' AT TIME ZONE 'UTC',
                    'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS f`, [lunes]);
  return rows[0].f as string;
}
const finBloque = (horas: number) => `${String(8 + horas).padStart(2, '0')}:00`;

async function crearBloque(opts: { advisorId: string; lunes: string; horas: number; motivo: string; createdBy: string | null }) {
  const id = `ae_${crypto.randomUUID()}`;
  await AdminEventsRepository.bulkInsert([{
    _id: id,
    eventGroupId: `aeg_${crypto.randomUUID()}`,
    advisorId: opts.advisorId,
    tipo: ADMIN_EVENT_TIPO_ASIGNACION,
    titulo: 'Horas administrativas asignadas',
    descripcion: opts.motivo,
    fechaInicio: await viernes8(opts.lunes),
    horas: opts.horas,
    createdBy: opts.createdBy,
    registrado: true,
    timeout: finBloque(opts.horas),
    notas: opts.motivo,
    motivoCierre: 'ASIGNACION',
  }]);
  return id;
}

const rotulo = (c: CursoSemana) => `${c.campaign} · ${c.tipoCurso} · Salón ${c.salon ?? '—'}`;

/**
 * Corre el proceso de UNA semana (idempotente: no repite la que ya quedó en el log).
 * Con `dryRun` calcula y devuelve sin escribir.
 */
export async function ejecutarSemana(lunes: string, opts: { dryRun?: boolean } = {}) {
  if (!esLunes(lunes)) throw new ValidationError('La semana debe empezar en lunes');
  const guias = await evaluarSemana(lunes);
  const { rows: vac } = await query<any>(`SELECT "advisorId" FROM "VACACIONES_HORAS" WHERE "semanaInicio" = $1::date`, [lunes]);
  const enVacaciones = new Set(vac.map((v: any) => v.advisorId));
  const { rows: previos } = await query<any>(`SELECT "advisorId" FROM "ASIGNACION_SEMANAL_LOG" WHERE "semanaInicio" = $1::date`, [lunes]);
  const yaProcesados = new Set(previos.map((v: any) => v.advisorId));

  const resultados: any[] = [];
  for (const g of guias) {
    if (yaProcesados.has(g.advisorId)) { resultados.push({ guia: g.guia, resultado: 'YA_PROCESADA' }); continue; }
    const cursos = g.cursos.length;
    let resultado: 'ASIGNADAS' | 'PERDIDAS' | 'VACACIONES';
    let motivo: string | null = null;
    let horas = g.horas;
    if (enVacaciones.has(g.advisorId)) {
      resultado = 'VACACIONES'; horas = 0; motivo = 'Semana de vacaciones: no aplica la tabla por cursos';
    } else if (g.sinCerrar.length || g.tarde.length) {
      resultado = 'PERDIDAS';
      motivo = 'Informes académicos sin cerrar a tiempo (plazo: domingo 23:59)';
    } else {
      resultado = 'ASIGNADAS';
    }
    const detalle = [
      ...g.sinCerrar.map(c => ({ salon: rotulo(c), estado: 'SIN_CERRAR' })),
      ...g.tarde.map(c => ({ salon: rotulo(c), estado: 'CERRADO_TARDE' })),
    ];
    let adminEventId: string | null = null;
    if (!opts.dryRun) {
      if (resultado === 'ASIGNADAS') {
        adminEventId = await crearBloque({
          advisorId: g.advisorId, lunes, horas,
          motivo: `Asignación semanal automática — ${cursos} curso(s), semana del ${lunes}`, createdBy: 'sistema',
        });
      }
      await query(
        `INSERT INTO "ASIGNACION_SEMANAL_LOG" ("_id","advisorId","semanaInicio","cursos","horas","resultado","motivo","detalle","adminEventId")
         VALUES ($1,$2,$3::date,$4,$5,$6,$7,$8::jsonb,$9) ON CONFLICT ("advisorId","semanaInicio") DO NOTHING`,
        [`asl_${crypto.randomUUID()}`, g.advisorId, lunes, cursos, horas, resultado, motivo, JSON.stringify(detalle), adminEventId],
      );
    }
    resultados.push({ guia: g.guia, cursos, horas, resultado, motivo, detalle });
  }
  return resultados;
}

/** Resultado ya registrado de una semana (pestaña «Asignación automática»). */
export async function resultadosSemana(lunes: string) {
  const { rows } = await query<any>(
    `SELECT l."advisorId", g."nombreCompleto" AS guia, l."cursos", l."horas", l."resultado", l."motivo", l."detalle"
       FROM "ASIGNACION_SEMANAL_LOG" l LEFT JOIN "GUIAS" g ON g."_id" = l."advisorId"
      WHERE l."semanaInicio" = $1::date ORDER BY g."nombreCompleto"`, [lunes]);
  return rows;
}

/** Semanas con horas perdidas de un guía (aviso del Control de Horas del guía). */
export async function semanasPerdidasDeGuia(advisorId: string, desde: string, hasta: string) {
  const { rows } = await query<any>(
    `SELECT "semanaInicio"::text AS semana, "horas", "motivo", "detalle"
       FROM "ASIGNACION_SEMANAL_LOG"
      WHERE "advisorId" = $1 AND "resultado" = 'PERDIDAS' AND "semanaInicio" BETWEEN $2::date AND $3::date
      ORDER BY "semanaInicio" DESC`, [advisorId, desde, hasta]);
  return rows;
}

/* ───────────────────────────── Vacaciones ───────────────────────────── */

export interface GuiaVacaciones { advisorId: string; guia: string; cursos: number; horasPorSemana: number }

/** Guías activos con cursos en la semana de inicio (candidatos a vacaciones). */
export async function candidatosVacaciones(fechaInicio: string): Promise<GuiaVacaciones[]> {
  if (!esLunes(fechaInicio)) throw new ValidationError('La fecha inicial debe ser un lunes');
  const guias = await evaluarSemana(fechaInicio);
  return guias.map(g => ({ advisorId: g.advisorId, guia: g.guia, cursos: g.cursos.length, horasPorSemana: g.cursos.length }));
}

export async function crearVacaciones(opts: { fechaInicio: string; fechaFin: string; advisorIds: string[]; createdBy: string | null }) {
  const { fechaInicio, fechaFin } = opts;
  if (!esLunes(fechaInicio)) throw new ValidationError('La fecha inicial debe ser un lunes');
  if (!esDomingo(fechaFin)) throw new ValidationError('La fecha final debe ser un domingo');
  if (fechaFin < fechaInicio) throw new ValidationError('La fecha final no puede ser anterior a la inicial');
  if (fechaInicio <= hoyEnChile()) throw new ValidationError('Las vacaciones deben empezar en una fecha futura');
  const ids = Array.from(new Set(opts.advisorIds.filter(Boolean)));
  if (!ids.length) throw new ValidationError('Selecciona al menos un guía');

  const candidatos = new Map((await candidatosVacaciones(fechaInicio)).map(c => [c.advisorId, c]));
  const semanas = semanasEntre(fechaInicio, fechaFin);
  const grupoId = `vac_${crypto.randomUUID()}`;
  const { rows: ya } = await query<any>(
    `SELECT "advisorId","semanaInicio"::text AS s FROM "VACACIONES_HORAS" WHERE "advisorId" = ANY($1::text[]) AND "semanaInicio" = ANY($2::date[])`, [ids, semanas]);
  if (ya.length) throw new ValidationError(`Ya hay vacaciones programadas para ${ya.length} guía(s)/semana(s) de ese rango`);

  let creados = 0; const omitidos: string[] = [];
  for (const advisorId of ids) {
    const c = candidatos.get(advisorId);
    if (!c || c.cursos === 0) { omitidos.push(advisorId); continue; }
    for (const semana of semanas) {
      const adminEventId = await crearBloque({
        advisorId, lunes: semana, horas: c.horasPorSemana,
        motivo: `Vacaciones — semana del ${semana} (${c.cursos} curso(s))`, createdBy: opts.createdBy,
      });
      await query(
        `INSERT INTO "VACACIONES_HORAS" ("_id","grupoId","advisorId","fechaInicio","fechaFin","semanaInicio","cursos","horas","adminEventId","createdBy")
         VALUES ($1,$2,$3,$4::date,$5::date,$6::date,$7,$8,$9,$10)`,
        [`vh_${crypto.randomUUID()}`, grupoId, advisorId, fechaInicio, fechaFin, semana, c.cursos, c.horasPorSemana, adminEventId, opts.createdBy],
      );
      creados++;
    }
  }
  return { grupoId, semanas: semanas.length, bloques: creados, omitidos };
}

export async function listarVacaciones() {
  const { rows } = await query<any>(
    `SELECT v."grupoId", v."fechaInicio"::text AS "fechaInicio", v."fechaFin"::text AS "fechaFin",
            v."advisorId", g."nombreCompleto" AS guia, v."cursos", v."horas",
            v."semanaInicio"::text AS semana, v."_id" AS id
       FROM "VACACIONES_HORAS" v LEFT JOIN "GUIAS" g ON g."_id" = v."advisorId"
      ORDER BY v."fechaInicio" DESC, g."nombreCompleto", v."semanaInicio"`);
  return rows;
}

/** Quita las semanas de un grupo que todavía no empiezan (las pasadas ya sumaron). */
export async function eliminarVacaciones(grupoId: string, advisorId?: string | null) {
  const hoy = hoyEnChile();
  const { rows } = await query<any>(
    `SELECT "_id","adminEventId" FROM "VACACIONES_HORAS"
      WHERE "grupoId" = $1 AND "semanaInicio" > $2::date ${advisorId ? 'AND "advisorId" = $3' : ''}`,
    advisorId ? [grupoId, hoy, advisorId] : [grupoId, hoy]);
  if (!rows.length) throw new ValidationError('No quedan semanas por venir para eliminar (las que ya empezaron no se tocan)');
  const eventos = rows.map((r: any) => r.adminEventId).filter(Boolean);
  if (eventos.length) await query(`DELETE FROM "ADMIN_EVENTS" WHERE "_id" = ANY($1::text[]) AND "tipo" = $2`, [eventos, ADMIN_EVENT_TIPO_ASIGNACION]);
  await query(`DELETE FROM "VACACIONES_HORAS" WHERE "_id" = ANY($1::text[])`, [rows.map((r: any) => r._id)]);
  return { eliminadas: rows.length };
}

export { lunesDeSemanaChile, MAX_CURSOS_TABLA };
