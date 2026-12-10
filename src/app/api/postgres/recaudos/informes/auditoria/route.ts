/** GET /api/postgres/recaudos/informes/auditoria?desde=&hasta= (opcionales) */
import { handlerWithAuth, successResponse } from '@/lib/api-helpers';
import { requirePermission } from '@/lib/api-permissions';
import { RecaudosPermission } from '@/types/permissions';
import { informeAuditoria } from '@/services/informe-auditoria.service';

const fecha = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);

export const GET = handlerWithAuth(async (req, _ctx, session) => {
  await requirePermission(session, RecaudosPermission.INFORMES_VER);
  await requirePermission(session, RecaudosPermission.INFORMES_AUDITORIA);

  const { searchParams } = new URL(req.url);
  return successResponse(await informeAuditoria(
    { role: ((session.user as any)?.role ?? '').toString(), email: session.user?.email ?? null },
    { desde: fecha(searchParams.get('desde')), hasta: fecha(searchParams.get('hasta')) }));
});
