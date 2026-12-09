import 'server-only'
import { handlerWithAuth, successResponse } from '@/lib/api-helpers'
import { query, queryOne } from '@/lib/postgres'
import { AcademicaRepository } from '@/repositories/academica.repository'
import { NotFoundError, ValidationError, AppError } from '@/lib/errors'
import { requirePermission } from '@/lib/api-permissions'
import { ServicioPermission } from '@/types/permissions'
import {
  esHoraNivelacionValida, esDuracionNivelacionValida, puedeConfirmar, solicitudAbierta,
  MENSAJE_CONFIRMACION_VENCIDA, MENSAJE_SOLICITUD_CERRADA,
} from '@/lib/nivelacion-confirmacion'
import { agendamientoDeNivelacionActualDe } from '@/services/nivelacion-agendada.service'

/** SUPER_ADMIN y ADMIN pueden solicitar/adicionar fuera de plazo (no confirmar). */
const esAdmin = (session: any) => ['SUPER_ADMIN', 'ADMIN'].includes(String(session?.user?.role || ''))
import { armarNivelacionViva } from '@/lib/nivelacion-viva'
import { nivelacionVivaDe, errorNivelacionSinResolver } from '@/services/nivelacion.service'

/**
 * GET /api/postgres/students/[id]/nivelacion
 * Devuelve el estado de nivelación del estudiante (ACADEMICA):
 *   { nivelacion: boolean, detalleNivelacion: any, viva, ... }
 * `viva` es la nivelación sin resolver (con la pestaña en la que está) o `null`:
 * con ella el panel del guía muestra la solicitud en solo lectura en vez de
 * dejar pedir otra.
 * [id] resuelve por _id/studentId/peopleId/numeroId (findByAnyId).
 */
export const GET = handlerWithAuth(async (_req, { params }, _session) => {
  const rec: any = await AcademicaRepository.findByAnyId(params.id)
  if (!rec?._id) throw new NotFoundError('ACADEMICA', params.id)
  // Módulo actual real: si sigue en el puente WELCOME (o sin nivel), el de PEOPLE;
  // si fue promovido, el de ACADEMICA. Curso real = PEOPLE.tipoCurso (o a.curso).
  const row = await queryOne<{
    nivelacion: boolean | null; detalleNivelacion: any; NivelacionHistory: any;
    a_nivel: string | null; a_curso: string | null; p_nivel: string | null; tipoCurso: string | null
  }>(
    `SELECT a."nivelacion", a."detalleNivelacion", a."NivelacionHistory",
            a."nivel" AS a_nivel, a."curso" AS a_curso, p."nivel" AS p_nivel, p."tipoCurso"
       FROM "ACADEMICA" a LEFT JOIN "PEOPLE" p ON p."_id" = a."peopleId"
      WHERE a."_id" = $1`,
    [rec._id]
  )
  const moduloActual = (row?.a_curso === 'WELCOME' || !row?.a_nivel) ? (row?.p_nivel || null) : row?.a_nivel
  return successResponse({
    nivelacion: row?.nivelacion ?? false,
    detalleNivelacion: row?.detalleNivelacion ?? null,
    viva: await nivelacionVivaDe(rec._id),
    historial: Array.isArray(row?.NivelacionHistory) ? row!.NivelacionHistory : [],
    moduloActual,
    curso: row?.tipoCurso || row?.a_curso || null,
  })
})

/**
 * PATCH /api/postgres/students/[id]/nivelacion
 * Body: { nivelacion: boolean, leccion, modulo?, hora, duracionMin, motivo }
 * Marca ACADEMICA.nivelacion y guarda la solicitud en
 * ACADEMICA.detalleNivelacion (jsonb: { leccion, modulo, hora, duracionMin,
 * motivo, fecha, marcadoPor }). `hora` y `duracionMin` son SUGERIDAS por el
 * guía: la duración real la fija el Área de Nivelación al crear el evento.
 *
 * El guía SÓLO SOLICITA. Con una nivelación viva (en Solicitudes, Agrupaciones
 * o Pendientes) la marca se rechaza con 409 y `detail.tipo =
 * 'nivelacion_sin_resolver'` — tanto pedir otra como cambiar o quitar la que
 * hay: desde que existe la gestiona el Área de Nivelación (`aprobar`,
 * `cancelar`, `confirmar`, y devolver/remover/cerrar en sus endpoints).
 */
export const PATCH = handlerWithAuth(async (request, { params }, session) => {
  const rec: any = await AcademicaRepository.findByAnyId(params.id)
  if (!rec?._id) throw new NotFoundError('ACADEMICA', params.id)

  const body = await request.json()

  // Estado actual (para el conteo)
  const cur = await queryOne<{ nivelacion: boolean | null; NivelacionCount: number | null }>(
    `SELECT "nivelacion", "NivelacionCount" FROM "ACADEMICA" WHERE "_id" = $1`, [rec._id]
  )
  const curNivel = cur?.nivelacion === true
  const curCount = Number(cur?.NivelacionCount) || 0

  // Acción APROBAR (reporte Nivelaciones) → resuelve el pendiente: sale de la lista
  // (nivelacion=false) y queda marcado aprobadoNivelacion=true. Se CONSERVA el conteo
  // y el detalle (registro), para que la próxima nivelación incremente a la 2ª.
  if (body?.aprobar === true) {
    await requirePermission(session, ServicioPermission.NIVELACIONES_GESTION as any)
    await query(
      `UPDATE "ACADEMICA" SET "nivelacion" = false, "aprobadoNivelacion" = true, "_updatedDate" = NOW() WHERE "_id" = $1`,
      [rec._id]
    )
    return successResponse({ nivelacion: false, aprobadoNivelacion: true, NivelacionCount: curCount })
  }
  // Acción CONFIRMAR desde Servicio → marca la confirmación en nombre del alumno.
  // Respeta el MISMO plazo que el alumno (viernes 12:00 o el inicio de la
  // nivelación): después nadie confirma, ni Servicio ni los administradores.
  // Queda registrado QUIÉN la confirmó.
  if (body?.confirmar === true) {
    await requirePermission(session, ServicioPermission.NIVELACIONES_GESTION as any)
    const cur2 = await queryOne<{ detalleNivelacion: any; aprobadoNivelacion: boolean | null }>(
      `SELECT "detalleNivelacion", "aprobadoNivelacion" FROM "ACADEMICA" WHERE "_id" = $1`, [rec._id]
    )
    const det = cur2?.detalleNivelacion || null
    if (!det?.fecha || !(curNivel || cur2?.aprobadoNivelacion === true)) {
      throw new ValidationError('Ese usuario no tiene una nivelación pendiente de confirmar')
    }
    if (det.confirmadoEn) {
      return successResponse({ confirmadoEn: det.confirmadoEn, confirmadoPor: det.confirmadoPor ?? null, yaEstaba: true })
    }
    const ag = await agendamientoDeNivelacionActualDe(rec._id, det.fecha).catch(() => null)
    if (!puedeConfirmar(det, new Date(), ag?.eventoDia ?? null)) {
      throw new AppError(MENSAJE_CONFIRMACION_VENCIDA, 400, 'VALIDATION_ERROR', { tipo: 'confirmacion_vencida' })
    }
    const confirmadoEn = new Date().toISOString()
    const nuevo = { ...det, confirmadoEn, confirmadoPor: 'SERVICIO', confirmadoPorNombre: session.user?.name || session.user?.email || null }
    await query(
      `UPDATE "ACADEMICA" SET "detalleNivelacion" = $2::jsonb, "_updatedDate" = NOW() WHERE "_id" = $1`,
      [rec._id, JSON.stringify(nuevo)]
    )
    return successResponse({ confirmadoEn, confirmadoPor: 'SERVICIO' })
  }

  // Acción CANCELAR (reporte) → quita la nivelación pendiente (decrementa el conteo)
  if (body?.cancelar === true) {
    await requirePermission(session, ServicioPermission.NIVELACIONES_GESTION as any)
    const nc = Math.max(0, curCount - (curNivel ? 1 : 0))
    await query(
      `UPDATE "ACADEMICA" SET "nivelacion" = false, "detalleNivelacion" = NULL, "NivelacionCount" = $2, "_updatedDate" = NOW() WHERE "_id" = $1`,
      [rec._id, nc]
    )
    return successResponse({ nivelacion: false, NivelacionCount: nc })
  }

  // Marca normal desde la sesión (casilla Nivelación)
  const nivelacion = body?.nivelacion === true
  const leccion = (body?.leccion || '').trim() || null
  const modulo = (body?.modulo || '').trim() || null
  const hora = (body?.hora || '').trim() || null
  // Llega como número desde el panel; se tolera el texto por si algún cliente lo
  // manda así. Vacío/nulo queda en null y lo rechaza la validación de abajo.
  const duracionMin = body?.duracionMin == null || body?.duracionMin === '' ? null : Number(body.duracionMin)
  const motivo = (body?.motivo || '').trim() || null

  // Con una nivelación viva el guía no puede pedir otra, ni cambiar o quitar la
  // que hay. Va ANTES de validar los datos: lo que hay que decirle es que ya
  // tiene una, no que le falta la lección.
  const viva = await nivelacionVivaDe(rec._id)
  if (viva) throw errorNivelacionSinResolver(viva)

  // Plazo del guía: todo el miércoles (cierra el jueves 00:00); se reabre el sábado 00:00.
  if (nivelacion && !solicitudAbierta() && !esAdmin(session)) {
    throw new AppError(MENSAJE_SOLICITUD_CERRADA, 400, 'VALIDATION_ERROR', { tipo: 'solicitud_cerrada' })
  }

  // Sin nivelación viva no hay nada que quitar. No se toca la fila: el detalle
  // que quede de una nivelación ya cerrada es historia, no una solicitud.
  if (!nivelacion) {
    return successResponse({ nivelacion: false, detalleNivelacion: null, NivelacionCount: curCount, viva: null })
  }

  // Pedir una nivelación exige decir SOBRE QUÉ, A QUÉ HORA, CUÁNTO TIEMPO y POR
  // QUÉ: sin hora y duración Servicio no puede armar los grupos, y sin el motivo
  // la solicitud llega sin contexto a quien la gestiona. Hora y duración son
  // sugeridas (el Área de Nivelación decide), pero igual se exigen. Se valida
  // aquí y no sólo en el panel.
  if (!leccion) throw new ValidationError('Elige la lección de la nivelación')
  if (!esHoraNivelacionValida(hora)) throw new ValidationError('Elige una hora sugerida válida para la nivelación')
  if (!esDuracionNivelacionValida(duracionMin)) throw new ValidationError('Elige la duración sugerida de la nivelación (entre 30 minutos y 1 hora)')
  if (!motivo) throw new ValidationError('Escribe el motivo de la nivelación')

  const detalle = { leccion, modulo, hora, duracionMin, motivo, fecha: new Date().toISOString(), marcadoPor: session.user?.email || null }

  // El WHERE repite la condición: si otro la pidió entre la lectura de arriba y
  // este UPDATE, no se pisa la suya.
  const upd = await query<{ NivelacionCount: number | null }>(
    `UPDATE "ACADEMICA"
        SET "nivelacion" = true, "detalleNivelacion" = $2::jsonb,
            "NivelacionCount" = COALESCE("NivelacionCount", 0) + 1, "_updatedDate" = NOW()
      WHERE "_id" = $1
        AND COALESCE("nivelacion", false) = false
        AND COALESCE("aprobadoNivelacion", false) = false
      RETURNING "NivelacionCount"`,
    [rec._id, JSON.stringify(detalle)]
  )
  if (!upd.rows.length) {
    const ahora = await nivelacionVivaDe(rec._id)
    if (ahora) throw errorNivelacionSinResolver(ahora)
    throw new ValidationError('No se pudo registrar la nivelación. Vuelve a intentarlo.')
  }

  const pedida = await nivelacionVivaDe(rec._id)
  return successResponse({
    nivelacion: true,
    detalleNivelacion: detalle,
    NivelacionCount: Number(upd.rows[0].NivelacionCount) || curCount + 1,
    viva: pedida ?? armarNivelacionViva({ nivelacion: true, detalle }),
  })
})
