import 'server-only';
import { handlerWithAuth, successResponse } from '@/lib/api-helpers';
import { requirePermission } from '@/lib/api-permissions';
import { AcademicoPermission } from '@/types/permissions';
import { listar, previsualizar, type FiltroReceso } from '@/services/receso.service';

/**
 * GET  /api/postgres/academic/receso            → recesos registrados.
 * POST /api/postgres/academic/receso            → vista previa (no escribe).
 *   Body: { filtro, desde, hasta }
 * Gateado por SUSPENDER_SESIONES.VER (consulta); aplicar/deshacer pide RECESO.
 */
export const GET = handlerWithAuth(async (_request, _ctx, session) => {
  await requirePermission(session, AcademicoPermission.SUSPENDER_SESIONES_VER);
  return successResponse({ recesos: await listar() });
});

export const POST = handlerWithAuth(async (request, _ctx, session) => {
  await requirePermission(session, AcademicoPermission.SUSPENDER_SESIONES_VER);
  const b = await request.json();
  const r = await previsualizar((b?.filtro || {}) as FiltroReceso, String(b?.desde || ''), String(b?.hasta || ''));
  return successResponse(r);
});
