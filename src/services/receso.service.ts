import 'server-only';
import { query, withTransaction } from '@/lib/postgres';
import { ValidationError, NotFoundError } from '@/lib/errors';
import { bookingConRegistroSql } from '@/lib/booking-registro';
import { parseHorario } from '@/lib/cursos-campaign';
import { esAprobadoSql } from '@/lib/estados';
import { sumarDias, diaSemanaDe } from '@/lib/talleres-temporada';
import { recolocarCursoDesdeHoy } from './cursos-campaign-eventos.service';

/**
 * Receso (Académico › Sesiones › Suspende Sesión › pestaña "Receso").
 *
 * Período en el que NO hay clases regulares para un alcance (campañas, cursos,
 * salones). Reutiliza el mecanismo de Suspende Sesión: cada día-clase del período
 * se registra en CURSOS_SUSPENSIONES (con `recesoId`, para poder deshacerlo junto) y
 * el curso se recoloca UNA vez (`recolocarCursoDesdeHoy`): las sesiones se corren al
 * final y se conserva el nº total de clases.
 *
 * Con muchos cursos, la recolocación va curso por curso (la pantalla avanza con una
 * barra, como "Recolocar clases" de Festivos): registrar el receso es una sola
 * transacción rápida y recolocar es reintentable porque las fechas ya quedaron
 * guardadas. IMPULSA no entra (su calendario es propio) ni los talleres, olimpiadas
 * o nivelaciones: sólo las sesiones del curso.
 */

const TZ = 'America/Santiago';
const MAX_DIAS = 120;
const hoyChile = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());

export interface FiltroReceso {
  /** "Todas" o una lista: no se puede dejar vacío (un receso global nunca por accidente). */
  todasCampanias?: boolean; campanias?: string[];
  todosCursos?: boolean; cursos?: string[];
  todosSalones?: boolean; salones?: string[];   // CURSOS_CAMPAIGN._id
  guias?: string[];                              // opcional: cursos que dicta ese guía
}

function validarFiltro(f: FiltroReceso) {
  const dim = (todo: boolean | undefined, lista: string[] | undefined, nombre: string) => {
    if (!todo && !(lista && lista.length)) throw new ValidationError(`Marca "Todos" o elige al menos una opción en ${nombre}.`);
  };
  dim(f.todasCampanias, f.campanias, 'Campaña');
  dim(f.todosCursos, f.cursos, 'Curso');
  dim(f.todosSalones, f.salones, 'Salón');
}

function validarPeriodo(desde: string, hasta: string) {
  const re = /^\d{4}-\d{2}-\d{2}$/;
  if (!re.test(desde || '') || !re.test(hasta || '')) throw new ValidationError('Indica la fecha desde y hasta del receso.');
  if (hasta < desde) throw new ValidationError('"Hasta" no puede ser anterior a "Fecha".');
  if (desde < hoyChile()) {
    throw new ValidationError('El receso empieza hoy o después: las clases ya dictadas no se tocan. Para una clase pasada que no se dictó usa Suspende sesión.');
  }
  let dias = 1, f = desde;
  while (f < hasta) { f = sumarDias(f, 1); dias++; }
  if (dias > MAX_DIAS) throw new ValidationError(`Un receso no puede pasar de ${MAX_DIAS} días.`);
}

interface CursoRow {
  _id: string; campaign: string; tipoCurso: string; salon: string | null;
  horarioCurso: string; guiaNombre: string | null;
}

/** Cursos del alcance: activos, sin IMPULSA, y que aún tienen clases por delante. */
async function cursosDelAlcance(f: FiltroReceso): Promise<CursoRow[]> {
  validarFiltro(f);
  const params: any[] = [];
  let sql = `
    SELECT cc."_id", cc."campaign", cc."tipoCurso", cc."salon", cc."horarioCurso", g."nombreCompleto" AS "guiaNombre"
      FROM "CURSOS_CAMPAIGN" cc LEFT JOIN "GUIAS" g ON g."_id" = cc."guia"
     WHERE cc."activa" = true AND UPPER(cc."tipoCurso") <> 'IMPULSA'`;
  if (!f.todasCampanias) { params.push(f.campanias); sql += ` AND cc."campaign" = ANY($${params.length})`; }
  if (!f.todosCursos) { params.push(f.cursos); sql += ` AND cc."tipoCurso" = ANY($${params.length})`; }
  if (!f.todosSalones) { params.push(f.salones); sql += ` AND cc."_id" = ANY($${params.length})`; }
  if (f.guias?.length) { params.push(f.guias); sql += ` AND cc."guia" = ANY($${params.length})`; }
  sql += ` ORDER BY cc."campaign", cc."tipoCurso", cc."salon"`;
  return (await query<CursoRow>(sql, params)).rows;
}

export interface CursoReceso {
  cursoCampaignId: string; curso: string; horarioCurso: string; guiaNombre: string | null;
  clasesEnPeriodo: number; conRegistro: number; alumnos: number;
  ultimaSesionAntes: string | null; sesionesTotal: number;
  /** Fechas que se suspenderán (sólo los días en que el curso tiene clase). */
  fechas: string[];
}

const nombre = (c: CursoRow) => `${c.campaign} · ${c.tipoCurso} · Salón ${c.salon || '—'}`;

/** Vista previa SIN escribir. Sólo lista los cursos que realmente tienen clases en el período. */
export async function previsualizar(f: FiltroReceso, desde: string, hasta: string) {
  validarPeriodo(desde, hasta);
  const cursos = await cursosDelAlcance(f);
  const out: CursoReceso[] = [];
  let sinClases = 0;
  for (const c of cursos) {
    const parsed = parseHorario(c.horarioCurso);
    const fechas: string[] = [];
    if (parsed) {
      for (let d = desde; d <= hasta; d = sumarDias(d, 1)) if (parsed.dias.includes(diaSemanaDe(d))) fechas.push(d);
    }
    const ev = (await query<{ n: number; reg: number; ultima: string | null; total: number }>(
      `SELECT COUNT(*) FILTER (WHERE c."dia" >= NOW() AND ((c."dia" AT TIME ZONE '${TZ}')::date) BETWEEN $2::date AND $3::date)::int AS n,
              COUNT(*) FILTER (WHERE c."dia" >= NOW() AND ((c."dia" AT TIME ZONE '${TZ}')::date) BETWEEN $2::date AND $3::date
                AND EXISTS (SELECT 1 FROM "ACADEMICA_BOOKINGS" b WHERE (b."eventoId" = c."_id" OR b."idEvento" = c."_id") AND ${bookingConRegistroSql('b')}))::int AS reg,
              MAX((c."dia" AT TIME ZONE '${TZ}')::date)::text AS ultima, COUNT(*)::int AS total
         FROM "CALENDARIO" c
        WHERE c."cursoCampaignId" = $1 AND UPPER(COALESCE(c."tipo",'SESSION')) = 'SESSION'`, [c._id, desde, hasta])).rows[0];
    if (!ev || ev.n === 0) { sinClases++; continue; }
    const al = (await query<{ n: number }>(
      `SELECT COUNT(DISTINCT p."_id")::int AS n FROM "PEOPLE" p
        WHERE p."campaign" = $1 AND p."tipoCurso" = $2 AND p."horarioCurso" = $3 AND p."salon" IS NOT DISTINCT FROM $4
          AND p."tipoUsuario" = 'BENEFICIARIO' AND ${esAprobadoSql('p."aprobacion"')}`,
      [c.campaign, c.tipoCurso, c.horarioCurso, c.salon])).rows[0]?.n ?? 0;
    out.push({
      cursoCampaignId: c._id, curso: nombre(c), horarioCurso: c.horarioCurso, guiaNombre: c.guiaNombre,
      clasesEnPeriodo: ev.n, conRegistro: ev.reg, alumnos: al, ultimaSesionAntes: ev.ultima, sesionesTotal: ev.total, fechas,
    });
  }
  return { cursos: out, sinClases };
}

/** Registra el receso y sus fechas (una transacción). La recolocación va aparte, curso por curso. */
export async function crear(
  f: FiltroReceso, desde: string, hasta: string, motivo: string,
  actor: { email?: string | null; nombre?: string | null },
) {
  if (!motivo || !motivo.trim()) throw new ValidationError('El motivo es obligatorio.');
  const { cursos } = await previsualizar(f, desde, hasta);
  if (!cursos.length) throw new ValidationError('Ningún curso del alcance tiene clases en ese período.');
  const recesoId = `rec_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
  await withTransaction(async (client) => {
    await client.query(
      `INSERT INTO "RECESOS" ("_id","motivo","desde","hasta","alcance","cursos","realizadoPor","realizadoPorNombre")
       VALUES ($1,$2,$3::date,$4::date,$5::jsonb,$6,$7,$8)`,
      [recesoId, motivo.trim(), desde, hasta, JSON.stringify(f), cursos.length, actor.email || null, actor.nombre || null]);
    for (const c of cursos) {
      for (const fecha of c.fechas) {
        await client.query(
          `INSERT INTO "CURSOS_SUSPENSIONES" ("_id","cursoCampaignId","fecha","motivo","realizadoPor","realizadoPorNombre","_createdDate","recesoId")
           VALUES ($1,$2,$3::date,$4,$5,$6,NOW(),$7) ON CONFLICT ("cursoCampaignId","fecha") DO NOTHING`,
          [`sus_${Math.random().toString(36).slice(2, 12)}${Date.now().toString(36)}`, c.cursoCampaignId, fecha,
           `[Receso] ${motivo.trim()}`, actor.email || null, actor.nombre || null, recesoId]);
      }
    }
  });
  return { recesoId, cursos: cursos.map((c) => ({ cursoCampaignId: c.cursoCampaignId, curso: c.curso })) };
}

export interface ResultadoRecolocar {
  cursoCampaignId: string; curso: string; ultimaSesionAntes: string | null; ultimaSesionDespues: string | null;
  sesionesAntes: number; sesionesDespues: number; conRegistro: number; error?: string;
}

async function resumen(cursoId: string) {
  const r = (await query<{ ultima: string | null; total: number }>(
    `SELECT MAX((c."dia" AT TIME ZONE '${TZ}')::date)::text AS ultima, COUNT(*)::int AS total
       FROM "CALENDARIO" c WHERE c."cursoCampaignId" = $1 AND UPPER(COALESCE(c."tipo",'SESSION')) = 'SESSION'`, [cursoId])).rows[0];
  return { ultima: r?.ultima ?? null, total: r?.total ?? 0 };
}

/** Recoloca UN curso (se llama una vez por curso desde la pantalla). Reintentable. */
export async function recolocar(cursoId: string): Promise<ResultadoRecolocar> {
  const c = (await query<CursoRow>(
    `SELECT "_id","campaign","tipoCurso","salon","horarioCurso", NULL AS "guiaNombre" FROM "CURSOS_CAMPAIGN" WHERE "_id" = $1`, [cursoId])).rows[0];
  if (!c) throw new NotFoundError('Curso', cursoId);
  const antes = await resumen(cursoId);
  try {
    const r = await recolocarCursoDesdeHoy(cursoId);
    const despues = await resumen(cursoId);
    return { cursoCampaignId: cursoId, curso: nombre(c), ultimaSesionAntes: antes.ultima, ultimaSesionDespues: despues.ultima,
             sesionesAntes: antes.total, sesionesDespues: despues.total, conRegistro: r.conRegistro };
  } catch (e: any) {
    return { cursoCampaignId: cursoId, curso: nombre(c), ultimaSesionAntes: antes.ultima, ultimaSesionDespues: null,
             sesionesAntes: antes.total, sesionesDespues: antes.total, conRegistro: 0, error: e?.message || String(e) };
  }
}

/**
 * Deshace un receso: quita sus fechas FUTURAS (las pasadas ya ocurrieron y quedan
 * como historia). Devuelve los cursos a recolocar, uno por uno, desde la pantalla.
 */
export async function deshacer(recesoId: string, actor: { email?: string | null }) {
  const rec = (await query<any>(`SELECT * FROM "RECESOS" WHERE "_id" = $1`, [recesoId])).rows[0];
  if (!rec) throw new NotFoundError('Receso', recesoId);
  if (!rec.activo) throw new ValidationError('Este receso ya se deshizo.');
  const quitadas = (await query<{ cursoCampaignId: string; fecha: string }>(
    `DELETE FROM "CURSOS_SUSPENSIONES" WHERE "recesoId" = $1 AND "fecha" >= $2::date
     RETURNING "cursoCampaignId", "fecha"::text AS "fecha"`, [recesoId, hoyChile()])).rows;
  await query(`UPDATE "RECESOS" SET "activo" = false, "deshechoPor" = $2, "deshechoEn" = NOW() WHERE "_id" = $1`,
    [recesoId, actor.email || null]);
  const ids = Array.from(new Set(quitadas.map((q) => q.cursoCampaignId)));
  const info = ids.length
    ? (await query<CursoRow>(`SELECT "_id","campaign","tipoCurso","salon","horarioCurso", NULL AS "guiaNombre" FROM "CURSOS_CAMPAIGN" WHERE "_id" = ANY($1)`, [ids])).rows
    : [];
  return { fechasQuitadas: quitadas.length, cursos: info.map((c) => ({ cursoCampaignId: c._id, curso: nombre(c) })) };
}

export interface RecesoRegistrado {
  _id: string; motivo: string; desde: string; hasta: string; cursos: number; activo: boolean;
  realizadoPorNombre: string | null; realizadoPor: string | null; _createdDate: string;
}

export async function listar(): Promise<RecesoRegistrado[]> {
  return (await query<RecesoRegistrado>(
    `SELECT "_id","motivo","desde"::text AS "desde","hasta"::text AS "hasta","cursos","activo",
            "realizadoPorNombre","realizadoPor","_createdDate"::text AS "_createdDate"
       FROM "RECESOS" ORDER BY "_createdDate" DESC LIMIT 100`)).rows;
}
