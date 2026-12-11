/** PATCH /api/postgres/recaudos/vigencias/[id] {primerDia, ultimoDia, opcionalDesde} */
import { handlerWithAuth, successResponse } from '@/lib/api-helpers';
import { requirePermission } from '@/lib/api-permissions';
import { RecaudosPermission } from '@/types/permissions';
import { editarVigencia } from '@/services/vigencias-recaudo.service';

export const PATCH = handlerWithAuth(async (req, { params }, session) => {
  await requirePermission(session, RecaudosPermission.VIGENCIAS_GESTIONAR);
  const b = await req.json().catch(() => ({}));
  return successResponse({ vigencia: await editarVigencia(params.id, {
    primerDia: String(b?.primerDia || ''), ultimoDia: String(b?.ultimoDia || ''), opcionalDesde: String(b?.opcionalDesde || ''),
  }) });
});
