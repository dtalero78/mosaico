import 'server-only'
import { handlerWithAuth, successResponse } from '@/lib/api-helpers'
import { requirePermission } from '@/lib/api-permissions'
import { query } from '@/lib/postgres'
import { InformesPermission } from '@/types/permissions'
import { ordenTipoCurso } from '@/lib/cursos-campaign'

/**
 * GET /api/postgres/reports/academica/x-niveles?curso&nivel&step&startDate&endDate
 *
 * Usuarios ACTIVOS en ACADEMICA por curso → módulo (`nivel`) → lección (`step`).
 * El mismo nombre de módulo existe en varios cursos, así que el módulo solo se
 * filtra dentro de un curso y la lección dentro de un módulo.
 *
 * startDate/endDate (opcionales): rango por fecha de contrato.
 * Gateado por INFORMES.ACADEMICA.X_NIVELES (SUPER_ADMIN/ADMIN bypass).
 */

const CDATE = `COALESCE(a."fechaContrato", (a."_createdDate" AT TIME ZONE 'America/Santiago')::date)`
const MAX_ROWS = 8000

// "Lección 06" y "Leccion 06" son la misma lección.
const sinTilde = (col: string) => `TRANSLATE(${col}, 'óÓ', 'oO')`
const CURSO = `COALESCE(NULLIF(TRIM(a."curso"), ''), 'Sin curso')`

const ACTIVOS = `
  a."nivel" IS NOT NULL AND TRIM(a."nivel") <> ''
  AND a."estadoInactivo" IS NOT TRUE
  AND NOT EXISTS (
    SELECT 1 FROM "PEOPLE" pp
    WHERE pp."numeroId" = a."numeroId"
      AND COALESCE(pp."contrato",'') LIKE 'PRB-%'
  )`

const numero = (s: string) => parseInt(s.replace(/[^0-9]/g, ''), 10) || 0

export const GET = handlerWithAuth(async (req, _ctx, session) => {
  await requirePermission(session, InformesPermission.ACAD_X_NIVELES)

  const { searchParams } = new URL(req.url)
  const param = (k: string) => (searchParams.get(k) || '').trim() || null
  const curso = param('curso')
  const nivel = curso ? param('nivel') : null
  const step = nivel ? param('step') : null
  const startDate = param('startDate')
  const endDate = param('endDate')

  const fechas = `
    AND ($1::date IS NULL OR ${CDATE} >= $1::date)
    AND ($2::date IS NULL OR ${CDATE} <= $2::date)`
  const where = `${ACTIVOS} ${fechas}
    AND ($3::text IS NULL OR ${CURSO} = $3)
    AND ($4::text IS NULL OR a."nivel" = $4)
    AND ($5::text IS NULL OR ${sinTilde('a."step"')} = ${sinTilde('$5::text')})`
  const params = [startDate, endDate, curso, nivel, step]

  const [rowsRes, resumenRes, ordenRes] = await Promise.all([
    query<{ nombre: string; id: string; correo: string | null; curso: string; nivel: string; step: string | null }>(`
      SELECT
        TRIM(CONCAT(COALESCE(a."primerNombre",''), ' ', COALESCE(a."primerApellido",''))) AS nombre,
        a."numeroId" AS id,
        a."email" AS correo,
        ${CURSO} AS curso,
        a."nivel",
        a."step"
      FROM "ACADEMICA" a
      WHERE ${where}`, params),
    // Todos los activos del rango agrupados: alimenta las fichas y los desplegables.
    query<{ curso: string; nivel: string; step: string; n: number }>(`
      SELECT ${CURSO} AS curso, a."nivel", COALESCE(${sinTilde('a."step"')}, '') AS step, COUNT(*)::int AS n
      FROM "ACADEMICA" a
      WHERE ${ACTIVOS} ${fechas}
      GROUP BY 1, 2, 3`, [startDate, endDate]),
    query<{ curso: string; code: string; orden: number }>(`
      SELECT "curso", "code", MIN("orden")::int AS orden FROM "NIVELES" GROUP BY 1, 2`),
  ])

  const orden = new Map(ordenRes.rows.map(r => [`${r.curso}|${r.code}`, r.orden]))
  const ordenModulo = (c: string, n: string) => orden.get(`${c}|${n}`) ?? 9999
  const porCursoYModulo = (a: { curso: string; nivel: string }, b: { curso: string; nivel: string }) =>
    ordenTipoCurso(a.curso) - ordenTipoCurso(b.curso)
    || a.curso.localeCompare(b.curso)
    || ordenModulo(a.curso, a.nivel) - ordenModulo(b.curso, b.nivel)
    || a.nivel.localeCompare(b.nivel)

  const rows = rowsRes.rows.sort((a, b) =>
    porCursoYModulo(a, b) || numero(a.step ?? '') - numero(b.step ?? '') || a.nombre.localeCompare(b.nombre, 'es'))

  const resumen = resumenRes.rows.sort(porCursoYModulo)
  const sumar = (filas: typeof resumen, clave: (r: typeof resumen[number]) => string) => {
    const m = new Map<string, number>()
    for (const r of filas) m.set(clave(r), (m.get(clave(r)) ?? 0) + r.n)
    return Array.from(m, ([nombre, n]) => ({ nombre, n }))
  }
  const delCurso = curso ? resumen.filter(r => r.curso === curso) : []
  const cursos = sumar(resumen, r => r.curso)
  const modulos = sumar(delCurso, r => r.nivel)
  const lecciones = nivel
    ? sumar(delCurso.filter(r => r.nivel === nivel && r.step), r => r.step)
        .map(x => x.nombre).sort((a, b) => numero(a) - numero(b))
    : []

  return successResponse({
    rows: rows.slice(0, MAX_ROWS),
    total: rows.length,
    capped: rows.length > MAX_ROWS,
    maxRows: MAX_ROWS,
    // Sin curso elegido se desglosa por curso; con curso, por módulo de ese curso.
    desglose: curso ? modulos : cursos,
    meta: {
      cursos: cursos.map(c => c.nombre), modulos: modulos.map(m => m.nombre), lecciones,
      curso: curso ?? '', nivel: nivel ?? '', step: step ?? '',
      startDate: startDate ?? '', endDate: endDate ?? '',
    },
  })
})
