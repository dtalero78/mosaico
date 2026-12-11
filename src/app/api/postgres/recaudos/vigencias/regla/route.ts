/** PUT /api/postgres/recaudos/vigencias/regla {diaInicio, diaFin, diaOpcional} — regla para generar años nuevos. */
import { handlerWithAuth, successResponse } from '@/lib/api-helpers';
import { requirePermission } from '@/lib/api-permissions';
import { RecaudosPermission } from '@/types/permissions';
import { setRegla } from '@/services/vigencias-recaudo.service';

export const PUT = handlerWithAuth(async (req, _ctx, session) => {
  await requirePermission(session, RecaudosPermission.VIGENCIAS_GESTIONAR);
  const b = await req.json().catch(() => ({}));
  return successResponse({ regla: await setRegla(
    { diaInicio: Number(b?.diaInicio), diaFin: Number(b?.diaFin), diaOpcional: Number(b?.diaOpcional) },
    session.user?.email ?? '') });
});
