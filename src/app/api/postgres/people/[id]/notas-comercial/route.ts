import { handlerWithAuth, successResponse } from '@/lib/api-helpers';
import { requirePermission } from '@/lib/api-permissions';
import { PersonPermission } from '@/types/permissions';
import { listarNotas, agregarNota } from '@/services/notas-comercial.service';

/**
 * GET  /api/postgres/people/[id]/notas-comercial → notas del contrato (titular o beneficiario).
 *      Gate: PERSON.INFO.NOTA_COMERCIAL_VER.
 * POST Body: { texto } → agrega una nota (inmutable). Gate: + PERSON.INFO.NOTA_COMERCIAL_AGREGAR.
 * Portado de LGS (5b46ae5).
 */
export const GET = handlerWithAuth(async (_req, { params }, session) => {
  await requirePermission(session, PersonPermission.NOTA_COMERCIAL_VER);
  return successResponse(await listarNotas(params.id));
});

export const POST = handlerWithAuth(async (req, { params }, session) => {
  await requirePermission(session, PersonPermission.NOTA_COMERCIAL_VER);
  await requirePermission(session, PersonPermission.NOTA_COMERCIAL_AGREGAR);
  const body = await req.json().catch(() => ({}));
  await agregarNota(params.id, body?.texto, session);
  return successResponse(await listarNotas(params.id));
});
