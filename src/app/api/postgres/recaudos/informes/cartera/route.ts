/** GET /api/postgres/recaudos/informes/cartera?corte=YYYY-MM-DD&pagos=todos|verificados */
import { handlerWithAuth, successResponse } from '@/lib/api-helpers';
import { requirePermission } from '@/lib/api-permissions';
import { ValidationError } from '@/lib/errors';
import { RecaudosPermission } from '@/types/permissions';
import { informeCartera } from '@/services/informe-cartera.service';

export const GET = handlerWithAuth(async (req, _ctx, session) => {
  await requirePermission(session, RecaudosPermission.INFORMES_VER);
  await requirePermission(session, RecaudosPermission.INFORMES_CARTERA);

  const { searchParams } = new URL(req.url);
  const corte = searchParams.get('corte') || '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(corte)) throw new ValidationError('Indica la fecha de corte');

  return successResponse(await informeCartera(
    { role: ((session.user as any)?.role ?? '').toString(), email: session.user?.email ?? null },
    corte, searchParams.get('pagos') === 'verificados'));
});
