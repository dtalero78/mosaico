/**
 * Vacaciones de guías (pestaña «Vacaciones» de Asignación Horas Administrativas).
 *   GET  ?candidatos=AAAA-MM-DD  → guías activos con cursos esa semana (lunes)
 *   GET                          → vacaciones programadas
 *   POST {fechaInicio, fechaFin, advisorIds[]} → crea los bloques (uno por guía y semana)
 *   DELETE ?grupoId[&advisorId]  → quita las semanas que aún no empiezan
 * Gateado por ACADEMICO.HORAS_ADMIN.VACACIONES.
 */
import 'server-only';
import { handlerWithAuth, successResponse } from '@/lib/api-helpers';
import { requirePermission } from '@/lib/api-permissions';
import { AcademicoPermission } from '@/types/permissions';
import { ValidationError } from '@/lib/errors';
import { candidatosVacaciones, crearVacaciones, listarVacaciones, eliminarVacaciones } from '@/services/horas-semanales.service';

export const GET = handlerWithAuth(async (request, _ctx, session) => {
  await requirePermission(session, AcademicoPermission.HORAS_ADMIN_VACACIONES);
  const { searchParams } = new URL(request.url);
  const cand = searchParams.get('candidatos');
  if (cand) return successResponse({ items: await candidatosVacaciones(cand) });
  return successResponse({ items: await listarVacaciones() });
});

export const POST = handlerWithAuth(async (request, _ctx, session) => {
  await requirePermission(session, AcademicoPermission.HORAS_ADMIN_VACACIONES);
  const b = await request.json();
  const r = await crearVacaciones({
    fechaInicio: String(b?.fechaInicio || ''),
    fechaFin: String(b?.fechaFin || ''),
    advisorIds: Array.isArray(b?.advisorIds) ? b.advisorIds.map(String) : [],
    createdBy: (session?.user as any)?.email ?? null,
  });
  return successResponse({ ...r, message: `Vacaciones programadas: ${r.bloques} bloque(s) en ${r.semanas} semana(s)` });
});

export const DELETE = handlerWithAuth(async (request, _ctx, session) => {
  await requirePermission(session, AcademicoPermission.HORAS_ADMIN_VACACIONES);
  const { searchParams } = new URL(request.url);
  const grupoId = searchParams.get('grupoId');
  if (!grupoId) throw new ValidationError('grupoId requerido');
  return successResponse(await eliminarVacaciones(grupoId, searchParams.get('advisorId')));
});
