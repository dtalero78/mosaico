import 'server-only'
import { handlerWithAuth, successResponse } from '@/lib/api-helpers'
import { requirePermission } from '@/lib/api-permissions'
import { ServicioPermission } from '@/types/permissions'
import { eventosEnDepuracion } from '@/services/nivelacion-depuracion.service'

/**
 * GET /api/postgres/reports/servicio/nivelaciones/depuracion
 *
 * Eventos de nivelación que no se van a dictar: vacíos, o en los que ningún
 * alumno confirmó al vencer el plazo (regla en `nivelacion-depuracion.service`).
 * Gateado por SERVICIO.NIVELACIONES.DEPURACION.
 */
export const GET = handlerWithAuth(async (_req, _ctx, session) => {
  await requirePermission(session, ServicioPermission.NIVELACIONES_DEPURACION as any)
  const eventos = await eventosEnDepuracion()
  return successResponse({ eventos, total: eventos.length })
})
