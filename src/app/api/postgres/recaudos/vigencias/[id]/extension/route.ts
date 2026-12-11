/**
 * PUT    /api/postgres/recaudos/vigencias/[id]/extension {gestorIds: string[] (o gestorId), ultimoDia, motivo}
 * DELETE /api/postgres/recaudos/vigencias/[id]/extension?gestorId=
 */
import { handlerWithAuth, successResponse } from '@/lib/api-helpers';
import { requirePermission } from '@/lib/api-permissions';
import { ValidationError } from '@/lib/errors';
import { RecaudosPermission } from '@/types/permissions';
import { guardarExtension, quitarExtension } from '@/services/vigencias-recaudo.service';

export const PUT = handlerWithAuth(async (req, { params }, session) => {
  await requirePermission(session, RecaudosPermission.VIGENCIAS_EXTENDER);
  const b = await req.json().catch(() => ({}));
  const gestorIds: string[] = Array.isArray(b?.gestorIds) ? b.gestorIds.map(String) : b?.gestorId ? [String(b.gestorId)] : [];
  if (!gestorIds.length) throw new ValidationError('Elige al menos un gestor.');
  return successResponse({ vigencia: await guardarExtension(
    params.id, gestorIds, String(b.ultimoDia || ''), String(b.motivo || ''), session.user?.email ?? '') });
});

export const DELETE = handlerWithAuth(async (req, { params }, session) => {
  await requirePermission(session, RecaudosPermission.VIGENCIAS_EXTENDER);
  const gestorId = new URL(req.url).searchParams.get('gestorId');
  if (!gestorId) throw new ValidationError('Elige el gestor.');
  return successResponse({ vigencia: await quitarExtension(params.id, gestorId) });
});
