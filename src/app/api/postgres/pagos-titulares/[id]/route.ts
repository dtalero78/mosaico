/**
 * API: /api/postgres/pagos-titulares/[id]
 *
 * GET    → un pago
 * PATCH  → actualiza campos (recomputa saldo)
 * DELETE → borra pago (validado: sólo admin). Exige { motivo } y deja copia en PAGOS_BITACORA
 */

import { handlerWithAuth, successResponse } from '@/lib/api-helpers';
import { requirePermission } from '@/lib/api-permissions';
import { PersonPermission } from '@/types/permissions';
import { pagosTitularesService } from '@/services/pagos-titulares.service';

const actorDe = (session: any) => ({
  email: session.user?.email ?? null,
  nombre: session.user?.name ?? null,
  rol: (session.user?.role ?? '') as string,
});

export const GET = handlerWithAuth(async (_req, ctx, session) => {
  await requirePermission(session, PersonPermission.PAGOS_VER);
  const pago = await pagosTitularesService.getById(ctx.params.id);
  return successResponse({ pago });
});

export const PATCH = handlerWithAuth(async (req, ctx, session) => {
  await requirePermission(session, PersonPermission.PAGOS_REGISTRAR);
  const body = await req.json();
  const pago = await pagosTitularesService.update(ctx.params.id, body, actorDe(session));
  return successResponse({ pago });
});

export const DELETE = handlerWithAuth(async (req, ctx, session) => {
  await requirePermission(session, PersonPermission.PAGOS_ELIMINAR);
  const body = await req.json().catch(() => ({}));
  await pagosTitularesService.remove(ctx.params.id, actorDe(session), body?.motivo);
  return successResponse({ deleted: true });
});
