import 'server-only';
import { handlerWithAuth, successResponse } from '@/lib/api-helpers';
import { resolveStudentFromSession } from '@/services/panel-estudiante.service';
import { ofertaParaAlumno, diasDeHorarios, inscribirAlumno, type AlumnoTaller } from '@/services/talleres-temporada.service';
import { enviarConfirmacionInscripcion, type ResultadoWhatsApp } from '@/services/talleres.service';
import { ValidationError } from '@/lib/errors';

/** El alcance del alumno sale de SU ficha, nunca del body. */
async function alumno(session: any): Promise<AlumnoTaller> {
  const s: any = await resolveStudentFromSession(session);
  return {
    academicaId: s.academicaId || s._id, numeroId: s.numeroId || '', primerNombre: s.primerNombre || '', primerApellido: s.primerApellido || '',
    celular: s.celular || '', plataforma: s.plataforma || '',
    campaign: s.campaign || '', curso: s.tipoCurso || s.curso || '', salon: s.salon || '',
  };
}

/** GET → horarios de temporada vigentes para el alumno (vacío = no se muestra el botón). */
export const GET = handlerWithAuth(async (_request, _ctx, session) => {
  const horarios = await ofertaParaAlumno(await alumno(session));
  // `dias`: fechas con un taller de temporada por comenzar (pintan el selector de fecha).
  return successResponse({ horarios, dias: await diasDeHorarios(horarios.map((h) => h.horarioId)) });
});

/** POST { horarioIds: string[] } → inscribe al horario (cubre sus eventos por comenzar). */
export const POST = handlerWithAuth(async (request, _ctx, session) => {
  const b = await request.json();
  if (!Array.isArray(b?.horarioIds) || !b.horarioIds.length) throw new ValidationError('Elige al menos un horario.');
  const r = await inscribirAlumno(await alumno(session), b.horarioIds.map(String));
  // Un solo WhatsApp por inscripción (best-effort: no deshace nada).
  let whatsapp: ResultadoWhatsApp | null = null;
  if (r.primerBookingId) { try { whatsapp = await enviarConfirmacionInscripcion(r.primerBookingId); } catch { whatsapp = null; } }
  return successResponse({ ...r, whatsapp }, 201);
});
