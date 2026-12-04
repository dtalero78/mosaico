import { NextRequest } from 'next/server';
import { handlerWithAuth, successResponse } from '@/lib/api-helpers';
import { requirePermission } from '@/lib/api-permissions';
import { AprobacionPermission } from '@/types/permissions';
import { editarDatosLibro, datosEditablesLibro } from '@/services/libro-edicion.service';

/**
 * GET   /api/postgres/libro-produccion/[titularId]/datos → valores actuales para el formulario.
 * PATCH /api/postgres/libro-produccion/[titularId]/datos
 * Body: { titular?: {primerNombre…, celular, email, domicilio, ciudad, observacionesContrato, referencia…},
 *         beneficiarios?: [{ id, primerNombre…, celular?, email? }], motivo }
 * Botón "Editar datos" del detalle del Libro. Gate: APROBACION.LIBRO_PRODUCCION.EDITAR.
 */
export const GET = handlerWithAuth(async (_req: NextRequest, ctx, session) => {
  await requirePermission(session, AprobacionPermission.LIBRO_PRODUCCION_EDITAR);
  return successResponse(await datosEditablesLibro(ctx.params.titularId));
});

export const PATCH = handlerWithAuth(async (req: NextRequest, ctx, session) => {
  await requirePermission(session, AprobacionPermission.LIBRO_PRODUCCION_EDITAR);
  const body = await req.json().catch(() => ({}));
  return successResponse(await editarDatosLibro(ctx.params.titularId, body || {}, session));
});
