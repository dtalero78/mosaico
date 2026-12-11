/**
 * GET /api/postgres/recaudos/vigencias/gestion?vigenciaId=&hasta=YYYY-MM-DD
 * Gestión por gestor: cuentas, recaudo esperado del corte (obligatorio y opcional)
 * y cobrado hasta la fecha de consulta.
 */
import { handlerWithAuth, successResponse } from '@/lib/api-helpers';
import { requirePermission } from '@/lib/api-permissions';
import { ValidationError } from '@/lib/errors';
import { RecaudosPermission } from '@/types/permissions';
import { gestionPorGestor } from '@/services/informe-cartera.service';

export const GET = handlerWithAuth(async (req, _ctx, session) => {
  await requirePermission(session, RecaudosPermission.VIGENCIAS_VER);
  const sp = new URL(req.url).searchParams;
  const vigenciaId = sp.get('vigenciaId');
  if (!vigenciaId) throw new ValidationError('Elige la vigencia.');
  return successResponse(await gestionPorGestor(
    { role: ((session.user as any)?.role ?? '').toString(), email: session.user?.email ?? null },
    vigenciaId, sp.get('hasta')));
});
