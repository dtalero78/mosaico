import { handlerWithAuth, successResponse } from '@/lib/api-helpers';
import { requirePermission } from '@/lib/api-permissions';
import { AcademicoPermission } from '@/types/permissions';
import { createEvent } from '@/services/calendar.service';
import { enrollStudents } from '@/services/enrollment.service';
import { resolverAlcance, mensajeSinAlumnos } from '@/services/graduacion.service';
import { ValidationError } from '@/lib/errors';
import { alumnosActivosDelAlcance, esModuloIntroductorio, LECCION_INTRODUCTORIA } from '@/services/introductoria.service';

/**
 * Deriva, de lo que manda el modal, los campos que se guardan en CALENDARIO.
 *
 * Existe como función porque la usan el evento PADRE y cada CURSO HIJO de un
 * grupo compartido: si el hijo no pasara por aquí quedaría con el título y la
 * lección del padre, que son de otro curso.
 *
 * TALLER/OLIMPIADA van a nivel de CURSO (nivel=curso, step=Lección,
 * nombreEvento=Tipo de club); el resto usa nivel=Módulo y step=Lección.
 */
function derivarCamposEvento(v: {
  esTaller: boolean;
  esGraduacion?: boolean;
  curso?: string | null;
  modulo?: string | null;
  leccion?: string | null;
  club?: string | null;
  titulo?: string | null;
}) {
  const curso = String(v.curso || '').trim();
  if (v.esGraduacion) {
    // Acto de cierre: sin módulo ni lección. `curso` puede ser Todos o una lista.
    return { nivel: curso || undefined, step: undefined, nombreEvento: 'Graduación', tituloONivel: `Graduación - ${curso || 'Todos'}` };
  }
  if (v.esTaller) {
    const nombreEvento = v.club || undefined;
    const tituloONivel = curso && curso !== 'Todos'
      ? `${curso}${v.club ? ` - ${v.club}` : ''}`
      : (v.club || curso || '');
    return { nivel: curso || undefined, step: v.leccion || undefined, nombreEvento, tituloONivel };
  }
  const nivel = v.modulo || undefined;
  const step = v.leccion || undefined;
  let tituloONivel = v.titulo || v.leccion || '';
  if (nivel) tituloONivel = nivel + (step ? ` - ${step}` : '');
  // Display "Curso - Módulo - Lección" cuando hay un curso real.
  if (curso && curso !== 'Todos') {
    const extras = [nivel, step].filter((x) => x && x !== 'Todos').join(' - ');
    tituloONivel = extras ? `${curso} - ${extras}` : curso;
  }
  return { nivel, step, nombreEvento: step, tituloONivel };
}

/**
 * POST /api/postgres/events
 *
 * Create a new event in the calendar.
 */
export const POST = handlerWithAuth(async (request, _ctx, session) => {
  await requirePermission(session, AcademicoPermission.CREAR_EVENTO);
  const body = await request.json();

  if (!body.dia) throw new ValidationError('dia is required');
  if (!body.advisor) throw new ValidationError('advisor is required');

  const diaDate = new Date(body.dia);
  const hora = body.hora || `${diaDate.getHours().toString().padStart(2, '0')}:${diaDate.getMinutes().toString().padStart(2, '0')}`;

  // Resolve nivel and step: frontend sends nivel in tituloONivel and step in nombreEvento.
  // For CLUB events, nombreEvento contains the full step name (e.g. "TRAINING - Step 32"),
  // so prefer it over the raw step number to keep step consistent with nombreEvento.
  const eventTipoRaw = body.tipo || body.evento;
  // OLIMPIADA se estructura igual que TALLER (a nivel de CURSO, con "Tipo" del
  // catálogo de clubs y Lección con opción "Todas"); sólo cambia el `tipo`
  // guardado, para poder filtrarlas y pintarlas aparte.
  const esTaller = eventTipoRaw === 'CLUB' || eventTipoRaw === 'OLIMPIADA';

  // Módulo y Lección del padre: el modal los manda en tituloONivel/nombreEvento
  // (nombres heredados) o, para Taller, en curso/club/leccion.
  const esGraduacion = eventTipoRaw === 'GRADUACION';
  const base = derivarCamposEvento({
    esTaller,
    esGraduacion,
    curso: body.curso,
    modulo: body.nivel || body.tituloONivel,
    leccion: esTaller ? body.leccion : (body.nombreEvento || body.step),
    club: body.club,
    titulo: body.titulo,
  });
  const nivel = base.nivel;
  const step = base.step;
  const nombreEventoFinal = base.nombreEvento;
  const tituloONivel = base.tituloONivel;

  // INTRODUCTORIO: un Módulo especial de las SESIONES. Agenda solo a los alumnos activos de la
  // campaña, curso y salón(es) elegidos; su asistencia es requerida.
  const esIntroductoria = !esTaller && !esGraduacion && esModuloIntroductorio(nivel) && (eventTipoRaw || 'SESSION') === 'SESSION';
  let alumnosIntroductoria: string[] = [];
  if (esIntroductoria) {
    if (!body.campaign || !body.curso || !body.salon) throw new ValidationError('Indica campaña, curso y salón de la sesión introductoria.');
    alumnosIntroductoria = await alumnosActivosDelAlcance({ campaign: body.campaign, curso: body.curso, salon: body.salon });
  }

  // WELCOME es un CURSO en el modal (no un tipo) → tipo='WELCOME' (morado).
  const tipoFinal = body.curso === 'WELCOME' ? 'WELCOME' : (eventTipoRaw || 'SESSION');

  // body.compartidoCon (opcional): los CURSOS ADICIONALES del grupo compartido
  // (1-2). Cada uno trae su propio alcance —campaña, curso, salón— y su propia
  // lección; los campos de CALENDARIO se derivan con la MISMA regla que el
  // padre, para que ningún hijo herede el título ni la lección de otro curso.
  const compartidoCon = Array.isArray(body.compartidoCon)
    ? body.compartidoCon
        .filter((c: any) => c && typeof c.curso === 'string' && c.curso.trim())
        .map((c: any) => {
          const d = derivarCamposEvento({
            esTaller,
            curso: c.curso,
            modulo: c.modulo ?? c.nivel,
            leccion: c.leccion ?? c.step,
            club: c.club ?? body.club,
            titulo: c.titulo,
          });
          return {
            campaign: typeof c.campaign === 'string' && c.campaign.trim() ? c.campaign.trim() : null,
            curso: c.curso.trim(),
            salon: typeof c.salon === 'string' && c.salon.trim() ? c.salon.trim() : null,
            nivel: d.nivel,
            step: d.step,
            nombreEvento: d.nombreEvento,
            tituloONivel: d.tituloONivel,
          };
        })
    : undefined;

  // GRADUACIÓN: los alumnos convocados salen del alcance (campaña + cursos + salones
  // DEL GUÍA). Sin nadie a quien convocar no se crea el evento.
  let alumnosGraduacion: string[] = [];
  if (esGraduacion) {
    if (!body.campaign || !body.curso || !body.salon) {
      throw new ValidationError('Indica campaña, cursos y salones de la graduación.');
    }
    const alc = await resolverAlcance({
      campaign: String(body.campaign), advisorId: String(body.advisor), curso: body.curso, salon: body.salon,
    });
    if (alc.academicaIds.length === 0) {
      throw new ValidationError(mensajeSinAlumnos(alc, String(body.campaign)));
    }
    alumnosGraduacion = alc.academicaIds;
  }

  const event = await createEvent({
    dia: body.dia,
    hora,
    advisor: body.advisor,
    nivel,
    step: esIntroductoria ? LECCION_INTRODUCTORIA : step,
    tipo: tipoFinal,
    titulo: body.titulo || tituloONivel || body.tituloONivel || nivel,
    nombreEvento: nombreEventoFinal || step,
    tituloONivel: tituloONivel || body.tituloONivel,
    linkZoom: body.linkZoom,
    limiteUsuarios: esGraduacion ? Math.max(alumnosGraduacion.length, 1)
      : esIntroductoria ? Math.max(alumnosIntroductoria.length, Number(body.limiteUsuarios) || 0, 1)
      : (body.limiteUsuarios || 30),
    // Duración propia (nivelación de 1 h). Sin ella se sigue derivando.
    duracionMin: body.duracionMin,
    club: body.club,
    observaciones: body.observaciones,
    campaign: body.campaign || null,
    guiaAlcance: esGraduacion ? String(body.advisor) : undefined,
    curso: body.curso || null,
    salon: body.salon || null,
    compartidoCon,
  });

  // Agendar de una vez a los alumnos elegidos (RECUPERACIÓN: se ofrece el salón
  // completo al guardar). Va aquí y no en una segunda llamada del navegador
  // porque un fallo a media vía dejaría la recuperación creada y sin nadie
  // dentro — el mismo motivo por el que 'Gestión de grupo' de nivelaciones
  // también crea y agenda en un solo endpoint.
  let agendados = 0;
  let errorAgendamiento: string | null = null;
  const aAgendar: string[] = esGraduacion
    ? alumnosGraduacion
    : esIntroductoria
    ? alumnosIntroductoria
    : Array.isArray(body.agendarAlumnos)
      ? body.agendarAlumnos.filter((x: any) => typeof x === 'string' && x.trim())
      : [];
  let canceladasPorGraduacion = 0;
  if (aAgendar.length > 0 && (event as any)?._id) {
    try {
      const rol = (session?.user as any)?.role;
      const comun = {
        eventId: (event as any)._id,
        studentIds: aAgendar,
        agendadoPor: session?.user?.name || session?.user?.email || undefined,
        agendadoPorEmail: session?.user?.email || undefined,
        agendadoPorRol: rol,
        // El rol REAL de la sesión, nunca del body: habilita el bypass de
        // capacidad e inactivos sólo a quien de verdad lo tiene.
        sessionRole: rol,
        // Agendamiento masivo al crear el evento (Recuperación al salón): el
        // límite lo acaba de poner quien agenda, así que no se le interrumpe
        // con el modal de sobrecupo.
        masivo: true,
      };
      if (esIntroductoria) {
        // Uno por uno: a quien se le cruza otra clase se omite y se informa, sin tumbar al resto.
        const omitidos: string[] = [];
        for (const id of aAgendar) {
          try { await enrollStudents({ ...comun, studentIds: [id] }); agendados++; }
          catch (e: any) { omitidos.push(e?.message || id); }
        }
        if (omitidos.length) errorAgendamiento = `${omitidos.length} alumno(s) no se pudieron agendar: ${omitidos.slice(0, 3).join(' | ')}${omitidos.length > 3 ? '…' : ''}`;
      } else {
        const r: any = await enrollStudents(comun);
        agendados = Array.isArray(r?.bookings) ? r.bookings.length : aAgendar.length;
        canceladasPorGraduacion = Array.isArray(r?.cancelados) ? r.cancelados.length : 0;
      }
    } catch (err: any) {
      // El evento YA existe: no se deshace por esto. Se informa para que se
      // pueda completar a mano en vez de perder lo creado.
      errorAgendamiento = err?.message || 'No se pudieron agendar los alumnos';
    }
  }

  return successResponse({
    event,
    agendados,
    canceladasPorGraduacion,
    errorAgendamiento,
    message: errorAgendamiento
      ? `Evento creado, pero no se pudo agendar: ${errorAgendamiento}`
      : agendados > 0
        ? `Evento creado con ${agendados} alumno(s) agendado(s)` +
          (canceladasPorGraduacion > 0 ? ` · se cancelaron ${canceladasPorGraduacion} clase(s) que se cruzaban` : '')
        : 'Evento creado exitosamente',
  });
});
