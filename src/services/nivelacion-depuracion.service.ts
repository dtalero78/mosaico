import 'server-only'
import { query } from '@/lib/postgres'
import { ahoraEnChile } from '@/lib/cursos-campaign'
import { corteConfirmacion } from '@/lib/nivelacion-confirmacion'
import { bookingConRegistroSql } from '@/lib/booking-registro'
import { agendamientosDeNivelacionActual } from '@/services/nivelacion-agendada.service'

/**
 * Pestaña DEPURACIÓN de Nivelaciones (dic-2026): los eventos NIVELACION que no
 * se van a dictar y conviene cancelar.
 *
 * Entra un evento (no cerrado) si:
 *   - **vacío**: no tiene ningún agendamiento vivo → entra de inmediato;
 *   - **nadie confirmó**: todos sus agendamientos vivos son de la nivelación
 *     ACTUAL de cada alumno, ninguno confirmó, ninguno tiene registro (asistencia,
 *     nota…) y ya pasó el plazo de confirmación del evento (viernes 12:00 de su
 *     semana, o su inicio si es antes) → entra al vencer el plazo.
 *
 * Basta UN alumno confirmado para que el evento se quede en Pendientes /
 * Confirmadas. Mientras está aquí, Pendientes y Confirmadas no lo muestran.
 *
 * Un agendamiento que NO es de la nivelación actual del alumno (una ya cerrada,
 * cuyo `detalleNivelacion` se borró) no se puede leer como «sin confirmar»: no
 * hay solicitud a la que mirar. Con uno así el evento no entra.
 */
export interface AlumnoDepuracion {
  academicaId: string
  bookingId: string
  nombre: string
  numeroId: string | null
  curso: string | null
  salon: string | null
  fechaSolicitud: string | null
}

export interface EventoDepuracion {
  eventoId: string
  dia: string | null
  modulo: string | null
  leccion: string | null
  guia: string | null
  duracionMin: number | null
  motivo: 'VACIO' | 'SIN_CONFIRMAR'
  /** `'YYYY-MM-DDTHH:mm'` de Chile. */
  corte: string
  alumnos: AlumnoDepuracion[]
}

/** Ventana hacia atrás: más allá de esto un evento vacío sin cerrar ya no estorba a nadie. */
const DIAS_ATRAS = 14

export async function eventosEnDepuracion(now: Date = new Date()): Promise<EventoDepuracion[]> {
  const eventos = (await query<any>(
    `SELECT c."_id", c."dia", c."nivel", c."step", c."duracionMin", g."nombreCompleto" AS guia
       FROM "CALENDARIO" c
       LEFT JOIN "GUIAS" g ON g."_id" = c."advisor"
      WHERE UPPER(COALESCE(c."tipo", '')) = 'NIVELACION'
        AND c."sesionCerrada" IS NOT TRUE
        AND c."dia" >= NOW() - INTERVAL '${DIAS_ATRAS} days'`
  )).rows
  if (!eventos.length) return []

  const ids = eventos.map((e) => e._id)
  const bookings = (await query<any>(
    `SELECT b."_id", b."idEstudiante", b."studentId", b."eventoId", b."idEvento",
            (${bookingConRegistroSql('b')}) AS "conRegistro"
       FROM "ACADEMICA_BOOKINGS" b
      WHERE (b."eventoId" = ANY($1::text[]) OR b."idEvento" = ANY($1::text[]))
        AND b."cancelo" IS NOT TRUE`,
    [ids]
  )).rows

  const porEvento = new Map<string, any[]>()
  for (const b of bookings) {
    const ev = ids.includes(b.eventoId) ? b.eventoId : b.idEvento
    const l = porEvento.get(ev)
    if (l) l.push(b); else porEvento.set(ev, [b])
  }

  const agendadas = await agendamientosDeNivelacionActual()
  // bookingId → academicaId de la nivelación viva que apunta a ese agendamiento.
  const vivoPorBooking = new Map<string, string>()
  agendadas.forEach((ag, academicaId) => vivoPorBooking.set(ag.bookingId, academicaId))

  const ahora = ahoraEnChile(now)
  const candidatos: Array<{ ev: any; motivo: EventoDepuracion['motivo']; corte: string; alumnos: Array<{ academicaId: string; bookingId: string }> }> = []

  for (const ev of eventos) {
    const corte = corteConfirmacion(null, ev.dia)
    const lista = porEvento.get(ev._id) || []
    if (!lista.length) {
      candidatos.push({ ev, motivo: 'VACIO', corte, alumnos: [] })
      continue
    }
    if (ahora < corte) continue
    if (lista.some((b) => b.conRegistro)) continue
    const alumnos: Array<{ academicaId: string; bookingId: string }> = []
    let valido = true
    for (const b of lista) {
      const academicaId = vivoPorBooking.get(b._id)
      if (!academicaId) { valido = false; break }
      alumnos.push({ academicaId, bookingId: b._id })
    }
    if (!valido) continue
    candidatos.push({ ev, motivo: 'SIN_CONFIRMAR', corte, alumnos })
  }
  if (!candidatos.length) return []

  // Datos de los alumnos + la confirmación: uno confirmado saca al evento.
  const acIds = Array.from(new Set(candidatos.flatMap((c) => c.alumnos.map((a) => a.academicaId))))
  const info = new Map<string, any>()
  if (acIds.length) {
    const filas = (await query<any>(
      `SELECT a."_id",
              (a."detalleNivelacion"->>'confirmadoEn') AS "confirmadoEn",
              (a."detalleNivelacion"->>'fecha') AS "fechaSolicitud",
              TRIM(REGEXP_REPLACE(CONCAT_WS(' ',
                COALESCE(p."primerNombre", a."primerNombre"),
                COALESCE(p."primerApellido", a."primerApellido")), '\\s+', ' ', 'g')) AS nombre,
              COALESCE(p."numeroId", a."numeroId") AS "numeroId",
              p."tipoCurso" AS curso, p."salon", p."contrato"
         FROM "ACADEMICA" a
         LEFT JOIN "PEOPLE" p ON p."_id" = a."peopleId"
        WHERE a."_id" = ANY($1::text[])`,
      [acIds]
    )).rows
    for (const f of filas) info.set(f._id, f)
  }

  const out: EventoDepuracion[] = []
  for (const c of candidatos) {
    if (c.alumnos.some((a) => info.get(a.academicaId)?.confirmadoEn)) continue
    out.push({
      eventoId: c.ev._id,
      dia: c.ev.dia ? new Date(c.ev.dia).toISOString() : null,
      modulo: c.ev.nivel ?? null,
      leccion: c.ev.step ?? null,
      guia: c.ev.guia ?? null,
      duracionMin: c.ev.duracionMin ?? null,
      motivo: c.motivo,
      corte: c.corte,
      alumnos: c.alumnos.map((a) => {
        const f = info.get(a.academicaId) || {}
        return {
          academicaId: a.academicaId,
          bookingId: a.bookingId,
          nombre: f.nombre || a.academicaId,
          numeroId: f.numeroId ?? null,
          curso: f.curso ?? null,
          salon: f.salon ?? null,
          fechaSolicitud: f.fechaSolicitud ?? null,
        }
      }),
    })
  }
  out.sort((a, b) => String(a.dia || '').localeCompare(String(b.dia || '')))
  return out
}

/** Ids de los eventos que están en Depuración (para sacarlos de Pendientes y Confirmadas). */
export async function idsEventosEnDepuracion(): Promise<Set<string>> {
  try {
    return new Set((await eventosEnDepuracion()).map((e) => e.eventoId))
  } catch {
    return new Set()
  }
}
