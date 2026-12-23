import 'server-only';
import { handlerWithAuth, successResponse } from '@/lib/api-helpers';
import { requirePermission } from '@/lib/api-permissions';
import { ServicioPermission } from '@/types/permissions';
import { ValidationError } from '@/lib/errors';
import { listar, opcionesCreacion, planificar, crear, inscritosDeHorario, type CrearInput } from '@/services/talleres-temporada.service';

/**
 * Servicio › Talleres temporada.
 *  GET  ?opciones=1       → catálogos de la creación (permiso CREAR)
 *  GET  ?inscritos=<id>   → inscritos de un horario (permiso VER)
 *  GET                    → talleres con horarios, salas y cupos (permiso VER)
 *  POST { preview:true, …} → vista previa con todas las fechas y los cruces (permiso CREAR)
 *  POST { …CrearInput }    → crea el taller completo en una transacción (permiso CREAR)
 */
export const GET = handlerWithAuth(async (request, _ctx, session) => {
  const sp = new URL(request.url).searchParams;
  if (sp.get('opciones')) {
    await requirePermission(session, ServicioPermission.TALLERES_TEMPORADA_CREAR);
    return successResponse({ opciones: await opcionesCreacion() });
  }
  await requirePermission(session, ServicioPermission.TALLERES_TEMPORADA_VER);
  if (sp.get('inscritos')) return successResponse({ inscritos: await inscritosDeHorario(String(sp.get('inscritos'))) });
  return successResponse({ talleres: await listar() });
});

export const POST = handlerWithAuth(async (request, _ctx, session) => {
  await requirePermission(session, ServicioPermission.TALLERES_TEMPORADA_CREAR);
  const b = await request.json();
  if (!b || typeof b !== 'object') throw new ValidationError('Datos no válidos.');
  const input = b as CrearInput;
  if (b.preview) return successResponse({ plan: await planificar(input) });
  const actor = { email: session.user?.email || null, nombre: (session.user as any)?.name || null };
  return successResponse(await crear(input, actor), 201);
});
