/** GET /api/postgres/recaudos/informes/cumplimiento?mes=YYYY-MM */
import { handlerWithAuth, successResponse } from '@/lib/api-helpers';
import { requirePermission } from '@/lib/api-permissions';
import { ValidationError } from '@/lib/errors';
import { RecaudosPermission } from '@/types/permissions';
import { informeCumplimiento, informeCumplimientoVigencia } from '@/services/informe-cartera.service';

export const GET = handlerWithAuth(async (req, _ctx, session) => {
  await requirePermission(session, RecaudosPermission.INFORMES_VER);
  await requirePermission(session, RecaudosPermission.INFORMES_CUMPLIMIENTO);

  const sp = new URL(req.url).searchParams;
  const sesion = { role: ((session.user as any)?.role ?? '').toString(), email: session.user?.email ?? null };
  const vigenciaId = sp.get('vigenciaId');
  if (vigenciaId) return successResponse(await informeCumplimientoVigencia(sesion, vigenciaId));

  const mes = sp.get('mes') || '';
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mes)) throw new ValidationError('Indica el mes (AAAA-MM)');
  return successResponse(await informeCumplimiento(sesion, mes));
});
