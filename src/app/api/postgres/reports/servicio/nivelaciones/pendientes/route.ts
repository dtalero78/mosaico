import 'server-only'
import { handlerWithAuth, successResponse } from '@/lib/api-helpers'
import { requirePermission } from '@/lib/api-permissions'
import { query } from '@/lib/postgres'
import { ServicioPermission } from '@/types/permissions'
import { condicionUsuarioSql, exprNombreCompleto } from '@/lib/filtro-usuario'
import { agendamientosDeNivelacionActual } from '@/services/nivelacion-agendada.service'
import { idsEventosEnDepuracion } from '@/services/nivelacion-depuracion.service'

/**
 * GET /api/postgres/reports/servicio/nivelaciones/pendientes?curso&leccion&guia
 *
 * Nivelaciones ya AGRUPADAS: aprobadas y con su evento creado, esperando que se
 * dicte y que el guía marque asistencia. Al cerrarse pasan al Histórico.
 *
 * Es el complemento exacto de Agrupaciones sobre el mismo universo
 * (`aprobadoNivelacion = true`): allí están las que todavía no tienen evento,
 * aquí las que ya lo tienen. La partición se DERIVA del agendamiento, no de una
 * bandera, para que borrar el evento o cancelar el agendamiento devuelva al
 * alumno a Agrupaciones sin que nadie tenga que acordarse de corregir un campo.
 *
 * El agendamiento que vale es el de la SOLICITUD ACTUAL (`nivelacion-agendada.
 * service`): el de una nivelación anterior sigue vivo como historia y, sin esa
 * acotación, un alumno con segunda nivelación salía aquí con la fecha de la
 * primera. Si tuviera más de uno, manda el creado más recientemente.
 *
 * Se distingue el evento que **ya pasó** y sigue sin cerrarse: ésa es la
 * nivelación que le falta gestionar al guía, y es lo que hay que poder ver.
 */
const MAX_ROWS = 5000

export const GET = handlerWithAuth(async (request, _ctx, session) => {
  await requirePermission(session, ServicioPermission.NIVELACIONES_PENDIENTES_VER)

  const { searchParams } = new URL(request.url)
  const curso = (searchParams.get('curso') || '').trim()
  const leccion = (searchParams.get('leccion') || '').trim()
  const guia = (searchParams.get('guia') || '').trim()
  const usuario = (searchParams.get('usuario') || '').trim()

  const agendadas = await agendamientosDeNivelacionActual()
  // Los eventos en Depuración (vacíos o sin ninguna confirmación al vencer el
  // plazo) se gestionan en su propia pestaña: aquí no se muestran.
  const enDepuracion = await idsEventosEnDepuracion()
  const ids = Array.from(agendadas.keys()).filter((id) => !enDepuracion.has(agendadas.get(id)!.eventoId))
  if (!ids.length) {
    return successResponse({ rows: [], total: 0, cursos: [], lecciones: [], guias: [] })
  }

  const where: string[] = [
    `a."aprobadoNivelacion" = true`,
    `COALESCE(p."contrato",'') NOT LIKE 'PRB-%'`,
    `a."_id" = ANY($1::text[])`,
  ]
  const params: any[] = [ids]
  let i = 2
  if (curso) { where.push(`p."tipoCurso" = $${i++}`); params.push(curso) }
  if (guia)  { where.push(`cc."guia" = $${i++}`); params.push(guia) }
  if (usuario) {
    const c = condicionUsuarioSql(exprNombreCompleto('p'), 'p."numeroId"', usuario, i)
    where.push(c.sql); params.push(...c.params); i += 2
  }

  const base = (await query<any>(
    `SELECT a."_id" AS "academicaId",
            p."tipoCurso" AS curso,
            TRIM(REGEXP_REPLACE(CONCAT_WS(' ', p."primerNombre", p."segundoNombre", p."primerApellido", p."segundoApellido"), '\\s+', ' ', 'g')) AS nombre,
            p."numeroId",
            p."salon",
            (a."detalleNivelacion"->>'fecha') AS "fechaSolicitud",
            (a."detalleNivelacion"->>'confirmadoEn') AS "confirmadoEn",
            (a."detalleNivelacion"->>'confirmadoPor') AS "confirmadoPor",
            (a."detalleNivelacion"->>'modulo') AS "moduloSolicitud",
            (a."detalleNivelacion"->>'leccion') AS "leccionSolicitud",
            cc."guia" AS "guiaId",
            g."nombreCompleto" AS "guiaCurso",
            COALESCE(a."NivelacionCount", 0)::int AS conteo
       FROM "ACADEMICA" a
       JOIN "PEOPLE" p ON p."_id" = a."peopleId"
       LEFT JOIN "CURSOS_CAMPAIGN" cc
         ON cc."campaign" = p."campaign" AND cc."tipoCurso" = p."tipoCurso" AND cc."horarioCurso" = p."horarioCurso" AND cc."salon" IS NOT DISTINCT FROM p."salon"
       LEFT JOIN "GUIAS" g ON g."_id" = cc."guia"
      WHERE ${where.join(' AND ')}
      LIMIT ${MAX_ROWS}`,
    params
  )).rows

  // El tema se busca aparte porque la lección buena es la del EVENTO, que sólo
  // se conoce después de cruzar en memoria.
  const claveDe = (r: any) => {
    const lec = agendadas.get(r.academicaId)?.leccion || r.leccionSolicitud
    return r.curso && lec ? `${r.curso}||${lec}` : null
  }
  const temas = new Map<string, string>()
  const claves = Array.from(new Set(base.map(claveDe).filter(Boolean))) as string[]
  if (claves.length) {
    const filas = (await query<any>(
      `SELECT n."curso", n."step", n."description"
         FROM "NIVELES" n
        WHERE (n."curso" || '||' || n."step") = ANY($1::text[])`,
      [claves]
    )).rows
    for (const f of filas) temas.set(`${f.curso}||${f.step}`, f.description)
  }

  const ahora = new Date().toISOString()
  let rows = base.map((r: any) => {
    const ev = agendadas.get(r.academicaId)
    const lec = ev?.leccion || r.leccionSolicitud || null
    return {
      academicaId: r.academicaId,
      curso: r.curso,
      nombre: r.nombre,
      numeroId: r.numeroId,
      fechaSolicitud: r.fechaSolicitud || null,
      confirmadoEn: r.confirmadoEn || null,
      confirmadoPor: r.confirmadoPor || null,
      salon: r.salon,
      modulo: ev?.modulo || r.moduloSolicitud || null,
      leccion: lec,
      tema: (r.curso && lec) ? (temas.get(`${r.curso}||${lec}`) ?? null) : null,
      guia: ev?.guia || r.guiaCurso || null,
      guiaId: r.guiaId,
      conteo: r.conteo,
      bookingId: ev?.bookingId || null,
      eventoId: ev?.eventoId || null,
      eventoDia: ev?.eventoDia || null,
      yaPaso: !!(ev?.eventoDia && ev.eventoDia < ahora),
    }
  })

  // La lección se filtra aquí y no en SQL porque la que vale es la del evento.
  if (leccion) rows = rows.filter((r) => (r.leccion || '') === leccion)
  // Orden por FECHA DE SOLICITUD: lo que importa aquí es quién lleva más tiempo
  // esperando su nivelación, no cuándo cae la sesión. Las que no la tengan
  // registrada (nivelaciones viejas) van al final en vez de encabezar la lista.
  rows.sort((a, b) => {
    const fa = a.fechaSolicitud || '9999'
    const fb = b.fechaSolicitud || '9999'
    return String(fa).localeCompare(String(fb))
      || String(a.curso || '').localeCompare(String(b.curso || ''))
      || String(a.nombre || '').localeCompare(String(b.nombre || ''))
  })

  // Catálogos sobre el universo de la pestaña (sin los filtros aplicados), para
  // poder volver a ampliar la consulta después de acotarla.
  const todas = base.map((r: any) => {
    const ev = agendadas.get(r.academicaId)
    return { curso: r.curso, leccion: ev?.leccion || r.leccionSolicitud, guiaId: r.guiaId, guiaNombre: ev?.guia || r.guiaCurso }
  })
  const uniq = (arr: any[]) => Array.from(new Set(arr.filter(Boolean))).sort()
  const cursos = uniq(todas.map((o) => o.curso))
  const lecciones = uniq(todas.map((o) => o.leccion))
  const guias = Array.from(
    new Map(todas.filter((o) => o.guiaId).map((o) => [o.guiaId, { id: o.guiaId, nombre: o.guiaNombre }])).values()
  )

  return successResponse({ rows, total: rows.length, cursos, lecciones, guias })
})
