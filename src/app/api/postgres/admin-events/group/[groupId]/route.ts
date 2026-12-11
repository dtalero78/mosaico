/**
 * GET    /api/postgres/admin-events/group/[groupId]  → el evento con todos sus guías
 * PUT    /api/postgres/admin-events/group/[groupId]  → editar datos y guías convocados
 * DELETE /api/postgres/admin-events/group/[groupId]
 *
 * DELETE elimina TODO el grupo (todas las filas con el mismo eventGroupId).
 * Útil cuando se creó un Meeting para 5 advisors y se quiere cancelar para
 * todos en bloque.
 *
 * Gateado por ADMIN_EVENTS.GESTIONAR.
 */
import 'server-only';
import { handlerWithAuth, successResponse } from '@/lib/api-helpers';
import { requirePermission } from '@/lib/api-permissions';
import { AcademicoPermission } from '@/types/permissions';
import { NotFoundError } from '@/lib/errors';
import { deleteAdminEventGroup, listAdminEvents, updateAdminEventGroup } from '@/services/admin-events.service';
import type { AdminEventTipo } from '@/lib/admin-event-window';

export const GET = handlerWithAuth(async (_request, { params }, session) => {
  await requirePermission(session, AcademicoPermission.ADMIN_EVENTS_GESTIONAR);
  const items = await listAdminEvents({ eventGroupId: params.groupId });
  if (items.length === 0) throw new NotFoundError('Admin Event Group', params.groupId);
  return successResponse({ items });
});

export const PUT = handlerWithAuth(async (request, { params }, session) => {
  await requirePermission(session, AcademicoPermission.ADMIN_EVENTS_GESTIONAR);
  const body = await request.json();
  const result = await updateAdminEventGroup(params.groupId, {
    advisorIds:  Array.isArray(body?.advisorIds) ? body.advisorIds.map(String) : [],
    tipo:        String(body?.tipo || '').toUpperCase() as AdminEventTipo,
    titulo:      body?.titulo ? String(body.titulo).trim() || null : null,
    descripcion: body?.descripcion ? String(body.descripcion).trim() || null : null,
    fechaInicio: String(body?.fechaInicio || '').trim(),
    horas:       Number(body?.horas),
    anfitrionId: String(body?.anfitrionId || '').trim() || null,
    editedBy:    (session?.user as any)?.email ?? null,
  });
  return successResponse(result);
});

export const DELETE = handlerWithAuth(async (_request, { params }, session) => {
  await requirePermission(session, AcademicoPermission.ADMIN_EVENTS_GESTIONAR);
  const n = await deleteAdminEventGroup(params.groupId);
  if (n === 0) throw new NotFoundError('Admin Event Group', params.groupId);
  return successResponse({ deleted: n });
});
