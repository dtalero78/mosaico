import 'server-only';
import { handlerWithAuth, successResponse } from '@/lib/api-helpers';
import { requirePermission } from '@/lib/api-permissions';
import { AcademicoPermission } from '@/types/permissions';
import { ValidationError } from '@/lib/errors';
import { crear, deshacer, recolocar, type FiltroReceso } from '@/services/receso.service';

/**
 * POST /api/postgres/academic/receso/aplicar   (permiso SUSPENDER_SESIONES.RECESO)
 *   { accion: 'crear', filtro, desde, hasta, motivo }  → registra el receso y devuelve los cursos
 *   { accion: 'recolocar', cursoCampaignId }            → recoloca UN curso (la pantalla los recorre)
 *   { accion: 'deshacer', recesoId }                    → quita las fechas futuras y devuelve los cursos a recolocar
 * El actor sale de la sesión, no del body.
 */
export const POST = handlerWithAuth(async (request, _ctx, session) => {
  await requirePermission(session, AcademicoPermission.SUSPENDER_SESIONES_RECESO);
  const b = await request.json();
  const actor = { email: session.user?.email || null, nombre: (session.user as any)?.name || null };

  if (b?.accion === 'crear') {
    return successResponse(await crear((b.filtro || {}) as FiltroReceso, String(b.desde || ''), String(b.hasta || ''), String(b.motivo || ''), actor));
  }
  if (b?.accion === 'recolocar') {
    if (!b.cursoCampaignId) throw new ValidationError('Falta el curso.');
    return successResponse({ resultado: await recolocar(String(b.cursoCampaignId)) });
  }
  if (b?.accion === 'deshacer') {
    if (!b.recesoId) throw new ValidationError('Falta el receso.');
    return successResponse(await deshacer(String(b.recesoId), actor));
  }
  throw new ValidationError('Acción no válida.');
});
