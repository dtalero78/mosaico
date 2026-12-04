/**
 * POST /api/postgres/reports/academico/sesiones-sin-gestion/cerrar
 * Body: { eventoIds: string[], motivo: string }
 *
 * Cierre masivo desde Procesos sin gestión (casilla por fila). Mismas reglas que
 * scripts/cierre-masivo-sesiones.js, salvo que AQUÍ NO SE TOCA LA ASISTENCIA:
 *   - sólo eventos ya ocurridos y sin cerrar (los demás se omiten, no fallan);
 *   - timeout = hora de FIN de la clase (duración real), en hora de Chile;
 *   - notasadvisor: se conserva lo del guía; si está vacío, nota de cierre con el motivo;
 *   - motivoCierre: 'SIN_ASISTENTES' si nadie tiene asistencia marcada, si no
 *     'CIERRE_MASIVO' (no cuenta en Gestión Coordinación);
 *   - copia previa en PURGE_LOG (tipoPurga 'CIERRE_MASIVO_SESIONES').
 * Gate: ACADEMICO.SESIONES_SIN_GESTION.CERRAR. El rol GUIA nunca.
 */
import 'server-only';
import crypto from 'crypto';
import { handlerWithAuth, successResponse } from '@/lib/api-helpers';
import { requirePermission } from '@/lib/api-permissions';
import { AcademicoPermission } from '@/types/permissions';
import { ForbiddenError, ValidationError } from '@/lib/errors';
import { queryMany, query, enTransaccion } from '@/lib/postgres';
import { eventEndDate } from '@/lib/event-duration';

const MAX = 2000;
const TZ = 'America/Santiago';
const horaChile = (d: Date) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(d);

export const POST = handlerWithAuth(async (req, _ctx, session) => {
  if ((session?.user as any)?.role === 'GUIA') throw new ForbiddenError('El guía no puede cerrar sesiones en bloque');
  await requirePermission(session, AcademicoPermission.SESIONES_SIN_GESTION_CERRAR);

  const body = await req.json().catch(() => ({}));
  const ids: string[] = Array.from(new Set((Array.isArray(body?.eventoIds) ? body.eventoIds : []).map(String).filter(Boolean)));
  const motivo = String(body?.motivo || '').trim();
  if (!ids.length) throw new ValidationError('No hay sesiones seleccionadas');
  if (ids.length > MAX) throw new ValidationError(`Máximo ${MAX} sesiones por cierre`);
  if (motivo.length < 10) throw new ValidationError('Escribe el motivo del cierre (mínimo 10 caracteres)');

  const actor = (session?.user as any)?.email || 'desconocido';
  const actorNombre = (session?.user as any)?.name || actor;

  return successResponse(await enTransaccion(async () => {
    const eventos = await queryMany<any>(
      `SELECT c."_id", c."tipo", c."dia", c."nombreEvento", c."duracionMin", c."advisor",
              c."sesionCerrada", c."fechaCierreSesion", c."motivoCierre", c."timeout", c."notasadvisor",
              EXISTS (SELECT 1 FROM "ACADEMICA_BOOKINGS" b
                       WHERE (b."eventoId" = c."_id" OR b."idEvento" = c."_id")
                         AND (b."asistio" = true OR b."asistencia" = true)) AS "conAsistencia"
         FROM "CALENDARIO" c
        WHERE c."_id" = ANY($1::text[]) AND c."dia" < NOW() AND c."sesionCerrada" IS NOT TRUE
        FOR UPDATE OF c`, [ids]);

    if (!eventos.length) return { cerradas: 0, omitidas: ids.length, CIERRE_MASIVO: 0, SIN_ASISTENTES: 0 };

    const plan = eventos.map(ev => ({
      id: ev._id,
      motivo: ev.conAsistencia ? 'CIERRE_MASIVO' : 'SIN_ASISTENTES',
      timeout: horaChile(eventEndDate(ev.dia, ev.tipo, ev.nombreEvento, ev.duracionMin)),
    }));
    const resumen = {
      cerradas: plan.length,
      omitidas: ids.length - plan.length,
      CIERRE_MASIVO: plan.filter(p => p.motivo === 'CIERRE_MASIVO').length,
      SIN_ASISTENTES: plan.filter(p => p.motivo === 'SIN_ASISTENTES').length,
    };

    await query(
      `INSERT INTO "PURGE_LOG" ("_id","tipoPurga","snapshot","motivo","realizadoPor","realizadoPorNombre","filasBorradas","_createdDate")
       VALUES ($1,'CIERRE_MASIVO_SESIONES',$2,$3,$4,$5,$6,NOW())`,
      [crypto.randomUUID(), JSON.stringify({ origen: 'PROCESOS_SIN_GESTION', eventos }),
       `Cierre masivo desde Procesos sin gestión: ${motivo}`, actor, actorNombre, JSON.stringify(resumen)]);

    await query(
      `UPDATE "CALENDARIO" c
          SET "sesionCerrada" = true, "fechaCierreSesion" = NOW(),
              "motivoCierre" = u.motivo, "timeout" = u.timeout,
              "notasadvisor" = COALESCE(NULLIF(TRIM(c."notasadvisor"), ''), $4),
              "_updatedDate" = NOW()
         FROM unnest($1::text[], $2::text[], $3::text[]) AS u(id, motivo, timeout)
        WHERE c."_id" = u.id AND c."sesionCerrada" IS NOT TRUE`,
      [plan.map(p => p.id), plan.map(p => p.motivo), plan.map(p => p.timeout),
       `Cierre administrativo en bloque — ${motivo} — ${actorNombre} (${actor})`]);

    return resumen;
  }));
});
