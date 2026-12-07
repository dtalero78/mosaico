import 'server-only'
import { handlerWithAuth, successResponse } from '@/lib/api-helpers'
import { requirePermission } from '@/lib/api-permissions'
import { query, withTransaction } from '@/lib/postgres'
import { ValidationError, ConflictError } from '@/lib/errors'
import { ServicioPermission } from '@/types/permissions'
import { eventosEnDepuracion } from '@/services/nivelacion-depuracion.service'
import { deleteEvent } from '@/services/calendar.service'
import { marcasDevolucion, conteoAlRemover } from '@/lib/nivelacion-retiro'
import { corteConfirmacion } from '@/lib/nivelacion-confirmacion'

/**
 * POST /api/postgres/reports/servicio/nivelaciones/depuracion/cancelar
 * Body: { eventoId, devolver: academicaIds[], motivo }
 *
 * Cancela un evento de la pestaña Depuración:
 *  1. el evento se elimina del calendario (deleteEvent): al guía le queda como
 *     «Suspendida» en Control de Horas, con el motivo;
 *  2. cada alumno marcado en `devolver` vuelve a **Solicitudes** sin aprobar —
 *     igual que «Devolver a Solicitudes» de Agrupaciones: conserva lo que pidió
 *     el guía y su conteo, y queda marcado «↩ Devuelta»;
 *  3. los demás se cierran en el **Histórico** como `CANCELADA_SIN_CONFIRMAR`
 *     (el conteo baja 1), igual que la cancelación del cron, y se pueden
 *     recuperar desde ahí.
 *
 * Se vuelve a comprobar que el evento siga en Depuración: si alguien confirmó
 * mientras tanto, ya no se cancela.
 */
export const POST = handlerWithAuth(async (request, _ctx, session) => {
  await requirePermission(session, ServicioPermission.NIVELACIONES_DEPURACION as any)

  const body = await request.json().catch(() => ({}))
  const eventoId = String(body?.eventoId || '').trim()
  const motivo = String(body?.motivo || '').trim()
  const devolver = new Set<string>(
    (Array.isArray(body?.devolver) ? body.devolver : []).filter((x: any) => typeof x === 'string' && x)
  )
  if (!eventoId) throw new ValidationError('Falta el evento')
  if (motivo.length < 5) throw new ValidationError('Escribe el motivo de la cancelación')

  const ev = (await eventosEnDepuracion()).find((e) => e.eventoId === eventoId)
  if (!ev) {
    throw new ConflictError('Ese evento ya no está en Depuración (alguien confirmó o cambió). Actualice la pantalla.')
  }

  const actorEmail = session.user?.email || 'servicio'
  const actor = (session.user as any)?.name || actorEmail

  // 1. El evento primero: si no se puede borrar (p. ej. ya tiene registro), no
  //    se toca a ningún alumno.
  await deleteEvent(eventoId, true, { actor: actorEmail, motivo: `[Depuración] ${motivo}` })

  // 2-3. Los alumnos.
  const ids = ev.alumnos.map((a) => a.academicaId)
  let devueltos = 0
  let cancelados = 0
  if (ids.length) {
    const filas = (await query<any>(
      `SELECT "_id", "detalleNivelacion", COALESCE("NivelacionCount", 0)::int AS conteo
         FROM "ACADEMICA" WHERE "_id" = ANY($1::text[])`,
      [ids]
    )).rows
    const ahora = new Date()
    await withTransaction(async (client) => {
      for (const f of filas) {
        if (devolver.has(f._id)) {
          await client.query(
            `UPDATE "ACADEMICA"
                SET "nivelacion" = true,
                    "aprobadoNivelacion" = false,
                    "detalleNivelacion" = (COALESCE("detalleNivelacion", '{}'::jsonb) - 'grupoId') || $2::jsonb,
                    "_updatedDate" = NOW()
              WHERE "_id" = $1`,
            [f._id, JSON.stringify(marcasDevolucion(actor, ahora))]
          )
          devueltos++
        } else {
          const det = f.detalleNivelacion || {}
          const entry = {
            fecha: ahora.toISOString(),
            fechaEvento: ev.dia,
            fechaSolicitud: det.fecha || null,
            modulo: det.modulo || ev.modulo || null,
            leccion: det.leccion || ev.leccion || null,
            conteo: f.conteo,
            confirmadoEn: null,
            confirmadoPor: null,
            resultado: 'CANCELADA_SIN_CONFIRMAR',
            comentario: `Cancelada en Depuración: nadie confirmó antes del ${corteConfirmacion(det, ev.dia).replace('T', ' ')} (hora de Chile). ${motivo}`,
            marcadoPor: actorEmail,
            cerradoPorServicio: true,
            solicitud: det,
          }
          await client.query(
            `UPDATE "ACADEMICA"
                SET "nivelacion" = false,
                    "aprobadoNivelacion" = false,
                    "detalleNivelacion" = NULL,
                    "NivelacionCount" = $2,
                    "NivelacionHistory" = COALESCE("NivelacionHistory", '[]'::jsonb) || $3::jsonb,
                    "_updatedDate" = NOW()
              WHERE "_id" = $1`,
            [f._id, conteoAlRemover(f.conteo), JSON.stringify([entry])]
          )
          cancelados++
        }
      }
    })
  }

  return successResponse({ eventoId, devueltos, cancelados })
})
