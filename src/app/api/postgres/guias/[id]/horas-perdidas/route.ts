/**
 * GET /api/postgres/guias/[id]/horas-perdidas?desde=AAAA-MM-DD&hasta=AAAA-MM-DD
 * Semanas en que el guía perdió las horas automáticas por informes sin cerrar a
 * tiempo. Aviso del Control de Horas: sólo con ACADEMICO.HORAS_ADMIN.VER_PERDIDAS,
 * y el rol GUIA sólo ve las suyas.
 */
import 'server-only';
import { handlerWithAuth, successResponse } from '@/lib/api-helpers';
import { requirePermission } from '@/lib/api-permissions';
import { AcademicoPermission } from '@/types/permissions';
import { exigirGuiaPropio } from '@/services/guia-sesion.service';
import { semanasPerdidasDeGuia } from '@/services/horas-semanales.service';

export const GET = handlerWithAuth(async (request, { params }, session) => {
  await requirePermission(session, AcademicoPermission.HORAS_ADMIN_VER_PERDIDAS);
  await exigirGuiaPropio(session, params.id);
  const { searchParams } = new URL(request.url);
  const desde = String(searchParams.get('desde') || '1970-01-01');
  const hasta = String(searchParams.get('hasta') || '2999-12-31');
  return successResponse({ items: await semanasPerdidasDeGuia(params.id, desde, hasta) });
});
