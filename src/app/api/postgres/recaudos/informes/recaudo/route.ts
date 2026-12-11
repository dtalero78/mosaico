/**
 * GET /api/postgres/recaudos/informes/recaudo?desde=&hasta=&por=pago|verificacion
 * Pagos del período para Recaudos › Informes › Recaudo.
 */
import { handlerWithAuth, successResponse } from '@/lib/api-helpers';
import { requirePermission } from '@/lib/api-permissions';
import { ValidationError } from '@/lib/errors';
import { RecaudosPermission } from '@/types/permissions';
import { pagosDelPeriodo } from '@/services/informe-recaudo.service';

const FECHA = /^\d{4}-\d{2}-\d{2}$/;

export const GET = handlerWithAuth(async (req, _ctx, session) => {
  await requirePermission(session, RecaudosPermission.INFORMES_VER);
  await requirePermission(session, RecaudosPermission.INFORMES_RECAUDO);

  const { searchParams } = new URL(req.url);
  const desde = searchParams.get('desde') || '';
  const hasta = searchParams.get('hasta') || '';
  if (!FECHA.test(desde) || !FECHA.test(hasta)) throw new ValidationError('Indica las fechas desde y hasta');
  if (desde > hasta) throw new ValidationError('La fecha inicial es posterior a la final');

  const data = await pagosDelPeriodo(
    { role: ((session.user as any)?.role ?? '').toString(), email: session.user?.email ?? null },
    { desde, hasta, por: searchParams.get('por') === 'verificacion' ? 'verificacion' : 'pago',
      vigenciaId: searchParams.get('vigenciaId') || null },
  );
  return successResponse(data);
});
