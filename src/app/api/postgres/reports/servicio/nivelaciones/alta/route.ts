import 'server-only'
import { handlerWithAuth, successResponse } from '@/lib/api-helpers'
import { requireAnyPermission } from '@/lib/api-permissions'
import { esRolGuia, guiaIdDeSesion } from '@/services/guia-sesion.service'
import { query, queryOne } from '@/lib/postgres'
import { ValidationError, NotFoundError, AppError } from '@/lib/errors'
import { ServicioPermission } from '@/types/permissions'
import {
  esHoraNivelacionValida, esDuracionNivelacionValida, adicionAbierta, solicitudAbierta,
  MENSAJE_ADICION_CERRADA, MENSAJE_SOLICITUD_CERRADA,
} from '@/lib/nivelacion-confirmacion'
import { nivelacionVivaDe, errorNivelacionSinResolver } from '@/services/nivelacion.service'

/**
 * POST /api/postgres/reports/servicio/nivelaciones/alta
 * Body: { academicaId, guiaId, modulo, leccion, hora, duracionMin, motivo }
 * (`hora` y `duracionMin` son SUGERIDAS: la duración real la fija el Área de
 * Nivelación al crear el evento.)
 *
 * Adiciona una nivelación desde Servicio, sin pasar por el panel del guía.
 * Es el gemelo del alta de Casos de Atención y comparte su cascada de opciones
 * (`/api/postgres/casos-atencion/alta-opciones`).
 *
 * La nivelación queda **a nombre del GUÍA** —es su alumno y su clase— pero se
 * registra quién la tecleó (`registradoPor`): sin eso, una nivelación levantada
 * por Servicio sería indistinguible de una que pidió el propio guía.
 *
 * Dos guardas que no se pueden dejar al front:
 *  - el guía tiene que dictar REALMENTE el salón del alumno, o se estaría
 *    pidiendo una nivelación a nombre de alguien que no le da clase;
 *  - el alumno no puede tener otra nivelación viva (pedida o ya aprobada), o
 *    aparecería dos veces en el flujo y el conteo quedaría inflado. Es la MISMA
 *    regla que rige la casilla del guía (`nivelacionVivaDe`).
 */
export const POST = handlerWithAuth(async (request, _ctx, session) => {
  // El botón tiene permiso propio; GESTION se sigue aceptando para no quitarle
  // el alta a quien ya la tenía (Servicio).
  await requireAnyPermission(session, [
    ServicioPermission.NIVELACIONES_ADICIONAR as any,
    ServicioPermission.NIVELACIONES_GESTION as any,
  ])

  // Plazos de la semana (hora de Chile): Servicio adiciona todo el jueves (cierra el viernes 00:00);
  // el guía que adiciona a su nombre, todo el miércoles (cierra el jueves 00:00; su propio corte).
  // Se reabren el sábado 00:00. SUPER_ADMIN y ADMIN pueden fuera de plazo.
  const rol = String((session as any)?.user?.role || '')
  if (!['SUPER_ADMIN', 'ADMIN'].includes(rol)) {
    if (esRolGuia(session)) {
      if (!solicitudAbierta()) throw new AppError(MENSAJE_SOLICITUD_CERRADA, 400, 'VALIDATION_ERROR', { tipo: 'solicitud_cerrada' })
    } else if (!adicionAbierta()) {
      throw new AppError(MENSAJE_ADICION_CERRADA, 400, 'VALIDATION_ERROR', { tipo: 'adicion_cerrada' })
    }
  }

  const body = await request.json().catch(() => ({}))
  const academicaId = String(body?.academicaId || '').trim()
  // Rol GUIA: la nivelación va SIEMPRE a su nombre; el guía que mande el
  // navegador se ignora (si no, podría pedirla a nombre de otro).
  let guiaId = String(body?.guiaId || '').trim()
  if (esRolGuia(session)) {
    const propio = await guiaIdDeSesion((session as any)?.user?.email)
    if (!propio) throw new ValidationError('Tu usuario no está registrado como guía.')
    guiaId = propio
  }
  const modulo = String(body?.modulo || '').trim()
  const leccion = String(body?.leccion || '').trim()
  const hora = String(body?.hora || '').trim()
  const duracionMin = body?.duracionMin == null || body?.duracionMin === '' ? null : Number(body.duracionMin)
  const motivo = String(body?.motivo || '').trim()

  if (!academicaId) throw new ValidationError('Falta el usuario')
  if (!guiaId) throw new ValidationError('Falta el guía')
  if (!leccion) throw new ValidationError('Falta la lección')
  if (!esHoraNivelacionValida(hora)) throw new ValidationError('Elige una hora sugerida válida para la nivelación')
  if (!esDuracionNivelacionValida(duracionMin)) throw new ValidationError('Elige la duración sugerida de la nivelación (entre 30 minutos y 1 hora)')
  if (!motivo) throw new ValidationError('Escribe el motivo de la nivelación')

  const alumno = await queryOne<any>(
    `SELECT a."_id",
            COALESCE(a."NivelacionCount", 0)::int AS conteo,
            p."tipoCurso", p."salon", p."campaign", p."horarioCurso",
            TRIM(REGEXP_REPLACE(CONCAT_WS(' ', p."primerNombre", p."primerApellido"), '\\s+', ' ', 'g')) AS nombre
       FROM "ACADEMICA" a
       JOIN "PEOPLE" p ON p."_id" = a."peopleId"
      WHERE a."_id" = $1`,
    [academicaId]
  )
  if (!alumno) throw new NotFoundError('ACADEMICA', academicaId)

  const viva = await nivelacionVivaDe(academicaId)
  if (viva) throw errorNivelacionSinResolver(viva)

  // El guía se comprueba contra el curso del alumno, no se confía en el que llegó.
  const guia = await queryOne<any>(
    `SELECT g."_id", g."email", g."nombreCompleto"
       FROM "GUIAS" g
      WHERE g."_id" = $1
        AND EXISTS (SELECT 1 FROM "CURSOS_CAMPAIGN" cc
                     WHERE cc."guia" = g."_id" AND cc."activa" = true
                       AND cc."tipoCurso" = $2 AND cc."campaign" = $3 AND cc."horarioCurso" = $4
                       AND cc."salon" IS NOT DISTINCT FROM $5)`,
    [guiaId, alumno.tipoCurso, alumno.campaign, alumno.horarioCurso, alumno.salon ?? null]
  )
  if (!guia) throw new ValidationError('El guía seleccionado no dicta el salón de ese usuario.')

  const detalle = {
    leccion,
    modulo: modulo || null,
    hora,
    duracionMin,
    motivo,
    fecha: new Date().toISOString(),
    marcadoPor: guia.email || null,
    registradoPor: session.user?.name || null,
    registradoPorEmail: session.user?.email || null,
  }

  // El WHERE repite la condición: si el guía la pidió entre la lectura de arriba
  // y este UPDATE, no se pisa la suya.
  const upd = await query(
    `UPDATE "ACADEMICA"
        SET "nivelacion" = true,
            "detalleNivelacion" = $2::jsonb,
            "NivelacionCount" = $3,
            "_updatedDate" = NOW()
      WHERE "_id" = $1
        AND COALESCE("nivelacion", false) = false
        AND COALESCE("aprobadoNivelacion", false) = false
      RETURNING "_id"`,
    [academicaId, JSON.stringify(detalle), alumno.conteo + 1]
  )
  if (!upd.rows.length) {
    const ahora = await nivelacionVivaDe(academicaId)
    if (ahora) throw errorNivelacionSinResolver(ahora)
    throw new ValidationError('No se pudo registrar la nivelación. Vuelve a intentarlo.')
  }

  return successResponse({
    academicaId,
    nombre: alumno.nombre,
    guia: guia.nombreCompleto,
    detalleNivelacion: detalle,
    NivelacionCount: alumno.conteo + 1,
  })
})
