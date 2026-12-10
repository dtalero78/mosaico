import 'server-only'
import { handlerWithAuth, successResponse } from '@/lib/api-helpers'
import { requirePermission } from '@/lib/api-permissions'
import { queryMany } from '@/lib/postgres'
import { InformesPermission } from '@/types/permissions'
import { hoyEnChile } from '@/lib/cursos-campaign'

/**
 * GET /api/postgres/reports/estadisticas/niveles?startDate&endDate&nivel
 *
 * Agendamientos a sesiones y talleres según la FECHA DE LA CLASE (hora de Chile).
 * `nivel` es el del evento: en los cursos MOSAICO, el curso (YOJI, OKINA…).
 */

const TZ = 'America/Santiago'
const NIVEL = `COALESCE(c."nivel", b."nivel")`
const TIPO = `COALESCE(c."tipo", b."tipo", b."tipoEvento")`

// $1 = fecha inicial, $2 = fecha final (ambas incluidas), $3 = nivel o NULL
const FROM = `
  FROM "ACADEMICA_BOOKINGS" b
  LEFT JOIN "CALENDARIO" c ON c."_id" = COALESCE(b."eventoId", b."idEvento")
  WHERE b."fechaEvento" >= ($1::date::timestamp AT TIME ZONE '${TZ}')
    AND b."fechaEvento" <  (($2::date + 1)::timestamp AT TIME ZONE '${TZ}')
    AND (b."cancelo" IS NULL OR b."cancelo" = false)
    AND COALESCE(c."nivel", b."nivel", '') NOT IN ('WELCOME','')
    AND ($3::text IS NULL OR ${NIVEL} = $3)
    AND NOT EXISTS (
      SELECT 1 FROM "PEOPLE" pp_prb
      WHERE pp_prb."numeroId" = b."numeroId"
        AND COALESCE(pp_prb."contrato",'') LIKE 'PRB-%'
    )`

const porNivel = (params: unknown[]) => queryMany(`
  SELECT ${NIVEL} AS nivel, COUNT(*)::int AS total
  ${FROM} AND ${TIPO} = 'SESSION'
  GROUP BY 1 ORDER BY 1`, params)

const porTaller = (params: unknown[]) => queryMany(`
  SELECT COALESCE(NULLIF(c."nombreEvento", ''), 'SIN TIPO') AS tipo_club, COUNT(*)::int AS total
  ${FROM} AND ${TIPO} = 'CLUB'
  GROUP BY 1 ORDER BY 2 DESC`, params)

/** Lunes y domingo de la semana en curso en Chile. */
function semanaActual(): { weekStart: string; weekEnd: string } {
  const lunes = new Date(`${hoyEnChile()}T00:00:00Z`)
  lunes.setUTCDate(lunes.getUTCDate() - ((lunes.getUTCDay() + 6) % 7))
  const domingo = new Date(lunes)
  domingo.setUTCDate(lunes.getUTCDate() + 6)
  return { weekStart: lunes.toISOString().slice(0, 10), weekEnd: domingo.toISOString().slice(0, 10) }
}

export const GET = handlerWithAuth(async (req, _ctx, session) => {
  await requirePermission(session, InformesPermission.EST_NIVELES)

  const { searchParams } = new URL(req.url)
  const startDate = searchParams.get('startDate') || '2020-01-01'
  const endDate   = searchParams.get('endDate')   || hoyEnChile()
  const nivel     = searchParams.get('nivel')     || null

  const { weekStart, weekEnd } = semanaActual()
  const periodo = [startDate, endDate, nivel]
  const semana = [weekStart, weekEnd, nivel]

  const [sesionesPorNivel, sesionesPorDia, clubesPorTipo, sesionesSemana, clubesSemana, niveles] = await Promise.all([
    porNivel(periodo),
    // ISO: 1 = lunes
    queryMany(`
      SELECT EXTRACT(ISODOW FROM b."fechaEvento" AT TIME ZONE '${TZ}')::int AS dow, COUNT(*)::int AS total
      ${FROM} AND ${TIPO} = 'SESSION'
      GROUP BY 1 ORDER BY 1`, periodo),
    porTaller(periodo),
    porNivel(semana),
    porTaller(semana),
    // Opciones del filtro: lo que tuvo sesiones en el período, sin filtrar por nivel.
    porNivel([startDate, endDate, null]),
  ])

  return successResponse({
    sesionesPorNivel,
    sesionesPorDia,
    clubesPorTipo,
    sesionesSemana,
    clubesSemana,
    niveles: (niveles as { nivel: string }[]).map(n => n.nivel),
    weekStart,
    weekEnd,
  })
})
