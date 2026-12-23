import 'server-only';
import { handlerWithAuth, successResponse } from '@/lib/api-helpers';
import { requirePermission, tienePermiso } from '@/lib/api-permissions';
import { AcademicoPermission, ServicioPermission } from '@/types/permissions';
import { ValidationError } from '@/lib/errors';
import { abrirSala, cerrarSala, moverEstudiantes, retirarEstudiantes } from '@/services/talleres-temporada.service';

/**
 * Servicio › Talleres temporada › gestión (permiso GESTIONAR). Todo rige desde el lunes siguiente.
 *  { accion:'abrir-sala', horarioId, guiaId, cupo, trasladar?:[academicaId] }
 *  { accion:'mover', horarioId, salaId, academicaIds }       (pasar a una sala llena exige el permiso de sobrecupo)
 *  { accion:'retirar', horarioId, academicaIds }
 *  { accion:'cerrar-sala', salaId }
 */
export const POST = handlerWithAuth(async (request, _ctx, session) => {
  await requirePermission(session, ServicioPermission.TALLERES_TEMPORADA_GESTIONAR);
  const b = await request.json();
  const actor = { email: session.user?.email || null, nombre: (session.user as any)?.name || null };
  // El permiso de sobrecupo se resuelve con la sesión, nunca con lo que mande el cliente.
  const sobrecupo = await tienePermiso(session, AcademicoPermission.SOBRECUPO_AUTORIZAR);

  switch (b?.accion) {
    case 'abrir-sala':
      return successResponse(await abrirSala(String(b.horarioId), { guiaId: String(b.guiaId || ''), cupo: Number(b.cupo), trasladar: b.trasladar || [] }, actor, sobrecupo));
    case 'mover':
      return successResponse(await moverEstudiantes(String(b.horarioId), String(b.salaId), b.academicaIds || [], actor, sobrecupo));
    case 'retirar':
      return successResponse(await retirarEstudiantes(String(b.horarioId), b.academicaIds || [], actor));
    case 'cerrar-sala':
      return successResponse(await cerrarSala(String(b.salaId), actor));
    default:
      throw new ValidationError('Acción no válida.');
  }
});
