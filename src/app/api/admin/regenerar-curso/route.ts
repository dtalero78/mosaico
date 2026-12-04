import 'server-only'
import { handlerWithAuth, successResponse } from '@/lib/api-helpers'
import { ForbiddenError, ValidationError } from '@/lib/errors'
import { query } from '@/lib/postgres'
import { recolocarCursoDesdeHoy } from '@/services/cursos-campaign-eventos.service'

/**
 * POST /api/admin/regenerar-curso   (SUPER_ADMIN)
 * Body: { cursoCampaignIds: string[] }
 *
 * Recoloca los eventos de CALENDARIO de los cursos indicados según su inicio, final,
 * horario, festivos y suspensiones actuales — SÓLO DE HOY EN ADELANTE y por diferencia
 * (`recolocarCursoDesdeHoy`): las clases que no cambian conservan id, agendamientos y
 * registro, y las ya dictadas no se tocan. Antes borraba y recreaba el curso entero.
 */
export const POST = handlerWithAuth(async (req, _ctx, session) => {
  if ((session.user as any)?.role !== 'SUPER_ADMIN') {
    throw new ForbiddenError('Solo SUPER_ADMIN puede regenerar eventos de curso.')
  }
  const body = await req.json().catch(() => ({}))
  const ids: string[] = Array.isArray(body?.cursoCampaignIds) ? body.cursoCampaignIds : []
  if (!ids.length) throw new ValidationError('cursoCampaignIds (array) es requerido.')

  const cursos = (await query(
    `SELECT "_id","campaign","tipoCurso","salon","guia","horarioCurso",
            "inicioCurso"::text AS "inicioCurso", "finalCurso"::text AS "finalCurso", "numeroUsuarios", "grupoHorarioId"
     FROM "CURSOS_CAMPAIGN" WHERE "_id" = ANY($1)`, [ids]
  )).rows

  const resultado: any[] = []
  let totalEventos = 0
  let totalBookings = 0
  for (const c of cursos) {
    try {
      const r = await recolocarCursoDesdeHoy(c._id)
      totalEventos += r.creadas
      totalBookings += r.bookings
      resultado.push({
        curso: `${c.campaign} · ${c.tipoCurso} · Salón ${c.salon}`,
        creadas: r.creadas, borradas: r.borradas, conRegistro: r.conRegistro, bookings: r.bookings, alumnos: r.alumnos,
      })
    } catch (e: any) {
      resultado.push({ curso: `${c.campaign} · ${c.tipoCurso} · Salón ${c.salon}`, error: e?.message || String(e) })
    }
  }
  return successResponse({ regenerados: resultado.filter(r => !r.error).length, totalEventos, totalBookings, resultado })
})
