import { NextRequest } from 'next/server';
import { handlerWithAuth, successResponse } from '@/lib/api-helpers';
import { requirePermission } from '@/lib/api-permissions';
import { AprobacionPermission } from '@/types/permissions';
import { previsualizarTraslado, trasladarVigencia } from '@/services/libro-produccion.service';

/**
 * POST /api/postgres/libro-produccion/traslado-vigencia
 * Body: { titularIds: string[], destino: 'anterior'|'siguiente'|'original', motivo?, preview? }
 * Botón «Mover de vigencia» del Libro de Producción: pasa contratos a la vigencia contigua a
 * la de su creación (o los devuelve a la original). Con preview:true sólo devuelve el plan.
 * Gate: APROBACION.LIBRO_PRODUCCION.TRASLADAR_VIGENCIA.
 */
export const POST = handlerWithAuth(async (req: NextRequest, _ctx, session) => {
  await requirePermission(session, AprobacionPermission.LIBRO_PRODUCCION_TRASLADAR_VIGENCIA);
  const body = await req.json().catch(() => ({}));
  const titularIds = Array.isArray(body?.titularIds) ? body.titularIds : [];
  if (body?.preview) return successResponse(await previsualizarTraslado(titularIds, body?.destino));
  return successResponse(await trasladarVigencia(titularIds, body?.destino, body?.motivo, session));
});
