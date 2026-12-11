/**
 * GET  /api/postgres/recaudos/vigencias?anio=2026   → vigencias (con extensiones) + regla + gestores
 * POST /api/postgres/recaudos/vigencias {anio}      → crea las que falten de ese año
 */
import { handlerWithAuth, successResponse } from '@/lib/api-helpers';
import { requirePermission } from '@/lib/api-permissions';
import { ValidationError } from '@/lib/errors';
import { RecaudosPermission } from '@/types/permissions';
import { generarAnio, getRegla, gestoresActivos, listarVigencias } from '@/services/vigencias-recaudo.service';

export const GET = handlerWithAuth(async (req, _ctx, session) => {
  // Los informes también leen la lista para su selector: basta con poder ver informes o vigencias.
  try { await requirePermission(session, RecaudosPermission.VIGENCIAS_VER); }
  catch { await requirePermission(session, RecaudosPermission.INFORMES_VER); }
  const a = Number(new URL(req.url).searchParams.get('anio'));
  const [vigencias, regla, gestores] = await Promise.all([
    listarVigencias(Number.isInteger(a) && a > 0 ? a : null), getRegla(), gestoresActivos(),
  ]);
  return successResponse({ vigencias, regla, gestores });
});

export const POST = handlerWithAuth(async (req, _ctx, session) => {
  await requirePermission(session, RecaudosPermission.VIGENCIAS_GESTIONAR);
  const body = await req.json().catch(() => ({}));
  const anio = Number(body?.anio);
  if (!Number.isInteger(anio)) throw new ValidationError('Indica el año.');
  return successResponse(await generarAnio(anio, session.user?.email ?? ''));
});
