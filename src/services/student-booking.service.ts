/**
 * Student Booking Service (MOSAICO)
 *
 * Agendamiento desde el panel del alumno: Welcome, Nivelación, Sesiones,
 * Talleres (CLUB) y Olimpiadas.
 *
 * REGLAS VIGENTES EN MOSAICO (decisión de negocio 2026-07-23):
 *  - Cuenta inactiva no agenda.
 *  - Cupo del evento (limiteUsuarios) y no inscribirse dos veces al mismo evento.
 *  - Anticipación mínima de 30 min; cancelación hasta 60 min antes.
 *  - No dos eventos en el MISMO instante (choque de horario).
 *  - SIN límites semanales, SIN regla de "sesión pendiente", SIN "una sesión por
 *    día": eran del motor LGS y en MOSAICO estorbaban (las sesiones del curso
 *    nacen PRECARGADAS con la aprobación, así que esas reglas bloqueaban todo).
 *  - SIN filtro Step/Jump ni ramas ESS: los eventos se filtran por módulo (nivel)
 *    o por CURSO (Talleres/Olimpiadas/Nivelación), no por progresión de steps.
 *
 * `getEffectiveStepNumber` se conserva EXPORTADO porque lo usan el header del
 * panel (panel-estudiante.service) y el auto-avance del motor dormido
 * (student.service) — pero el agendamiento ya no depende de él.
 */

import 'server-only';
import { CalendarioRepository } from '@/repositories/calendar.repository';
import { BookingRepository } from '@/repositories/booking.repository';
import { StepOverridesRepository } from '@/repositories/niveles.repository';
import { ValidationError, ConflictError, NotFoundError, ForbiddenError } from '@/lib/errors';
import { ids } from '@/lib/id-generator';
import { queryMany, queryOne, transaction } from '@/lib/postgres';
import { eventEndDate, agendamientoSeCruza, crucePermitido } from '@/lib/event-duration';
import { TIPOS_AGENDABLES_PANEL, motivoFueraDeAlcance, type AlumnoAlcance } from '@/lib/alcance-evento';
import { extractStepNumber, isExitosa as isExitosaBooking, aproboElJump as aproboElJumpBooking, getClassType as getClassTypeBooking, esTrainingClub } from '@/lib/motor-academico';

// --- Helpers (mirrors progress.service.ts logic) ---

/**
 * Determines the first incomplete step number for a student in their current nivel.
 * Returns 0 if all steps are complete or nivel has no steps in NIVELES.
 */
export async function getEffectiveStepNumber(
  academicaId: string,
  nivel: string
): Promise<number> {
  if (!nivel) return 0;

  const stepsRows = await queryMany<{ step: string }>(
    `SELECT DISTINCT "step" FROM "NIVELES" WHERE "code" = $1 AND "step" != 'WELCOME' ORDER BY "step"`,
    [nivel]
  );
  if (stepsRows.length === 0) return 0;

  const allSteps = stepsRows
    .map(r => r.step)
    .sort((a, b) => (extractStepNumber(a) ?? 0) - (extractStepNumber(b) ?? 0));

  const classes = await queryMany(
    `SELECT b."tipo", b."nombreEvento", b."asistio", b."asistencia", b."participacion", b."noAprobo",
            COALESCE(c."step", b."step") AS "step"
     FROM "ACADEMICA_BOOKINGS" b
     LEFT JOIN "CALENDARIO" c ON (c."_id" = b."eventoId" OR c."_id" = b."idEvento")
     WHERE (b."idEstudiante" = $1 OR b."studentId" = $1)
       AND COALESCE(c."nivel", b."nivel") = $2
       AND (b."cancelo" IS NULL OR b."cancelo" = false)`,
    [academicaId, nivel]
  );

  // STEP_OVERRIDES uses ACADEMICA _id (academicaId)
  const overrides = await StepOverridesRepository.findByStudentId(academicaId);
  const overrideMap = new Map(overrides.map((o: any) => [o.step, o.isCompleted]));

  for (const stepName of allSteps) {
    const stepNum = extractStepNumber(stepName);
    if (stepNum === null) continue;

    const overrideVal = overrideMap.get(stepName);
    if (overrideVal === true) continue;   // completed by override → next step
    if (overrideVal === false) return stepNum; // forced incomplete

    const clasesDelStep = classes.filter(c => {
      const n = extractStepNumber(c.step || '');
      return n === stepNum;
    });

    const esJump = stepNum > 0 && stepNum % 5 === 0;

    if (esJump) {
      // Jump approved when ANY booking satisfies the strict rule (see aproboElJumpBooking).
      // Failed attempts (noAprobo=true) on earlier bookings don't block a later success.
      const aprobado = clasesDelStep.some(c => aproboElJumpBooking(c));
      if (!aprobado) return stepNum;
    } else {
      const sesionesExitosas = clasesDelStep.filter(c => getClassTypeBooking(c) === 'SESSION' && isExitosaBooking(c)).length;
      // Only TRAINING clubs count toward step completion
      const trainingClubsExitosos = clasesDelStep.filter(c => {
        if (getClassTypeBooking(c) !== 'CLUB') return false;
        const name = c.step || c.nombreEvento || '';
        return esTrainingClub(name) && isExitosaBooking(c);
      }).length;
      if (sesionesExitosas < 2 || trainingClubsExitosos < 1) return stepNum;
    }
  }

  return 0; // all steps complete
}

const CANCEL_DEADLINE_MINUTES = 60;
const BOOKING_MIN_ADVANCE_MINUTES = 30;

// All events in CALENDARIO store correct UTC timestamps (fix applied 2026-04-15).
// Wix-migrated events were normalized via: dia = (dia::timestamp AT TIME ZONE 'America/Bogota')
// and origen set to 'POSTGRES'. This function is now a simple wrapper.
function eventDiaToUTC(dia: any): Date {
  return new Date(dia);
}

/** Eventos con más de esto en el pasado ya no se ofrecen (claramente pasaron). */
const PASADO_MAX_MIN = 60;

/**
 * Alcance de lo que el alumno puede ver, común a "eventos del día" y a "días
 * con evento" — con dos copias el selector de fecha marcaría un día que luego
 * la lista no muestra.
 *
 * Talleres (CLUB), Olimpiadas y Nivelación se filtran por CURSO — un alumno
 * YOJI ve los de YOJI sin importar su módulo actual. Los TALLERES y las
 * OLIMPIADAS además se acotan a SU SALÓN: se programan para un grupo concreto.
 * El comodín 'Todos' (curso y/o salón) abre el evento al resto. La Nivelación
 * no lleva salón: la asigna Servicio, alumno por alumno. El resto va por módulo.
 */
function alcanceDelAlumno(nivel: string, tipo?: string, curso?: string, salon?: string, campaign?: string) {
  const tipoUp = String(tipo || '').toUpperCase();
  const esTaller = tipoUp === 'CLUB' || tipoUp === 'OLIMPIADA';
  const esPorCurso = esTaller || tipoUp === 'NIVELACION';
  // Talleres y Olimpiadas: curso + salón + CAMPAÑA (misma regla que valida
  // `bookEvent`, en lib/alcance-evento). La Nivelación sólo por curso: la arma
  // Servicio juntando alumnos que pueden ser de campañas distintas.
  return (esPorCurso && curso)
    ? {
        tipo, cursoAlumno: curso,
        salonAlumno: esTaller ? (salon || undefined) : undefined,
        campaignAlumno: esTaller ? (campaign || undefined) : undefined,
        excluirTallerTemporada: esTaller,
      }
    : { nivel, tipo };
}

/**
 * Ventana UTC que cubre los días LOCALES `desde..hasta` (YYYY-MM-DD) del alumno.
 * `tzOffset` son los minutos desde UTC como los da el navegador
 * (`getTimezoneOffset()`: Chile UTC-3 = 180, Colombia UTC-5 = 300).
 */
function ventanaUTC(desde: string, hasta: string, tzOffset: number) {
  const offsetMs = tzOffset * 60 * 1000;
  // medianoche local + offset = su equivalente en UTC
  return {
    startDate: new Date(new Date(`${desde}T00:00:00`).getTime() + offsetMs).toISOString(),
    endDate: new Date(new Date(`${hasta}T23:59:59`).getTime() + offsetMs).toISOString(),
  };
}

/**
 * Días LOCALES del alumno (YYYY-MM-DD) que tienen al menos un evento del tipo
 * pedido dentro de `desde..hasta`. Alimenta el selector de fecha de los
 * Talleres, que pinta el miércoles y el viernes con taller programado; por eso
 * usa exactamente el mismo alcance que la lista del día y descarta lo que esa
 * lista tampoco ofrecería (más de PASADO_MAX_MIN en el pasado).
 */
export async function getDiasConEventos(
  nivel: string,
  desde: string,
  hasta: string,
  tipo?: string,
  tzOffset: number = 0,
  curso?: string,
  salon?: string,
  campaign?: string
): Promise<string[]> {
  const events = await CalendarioRepository.findEvents({
    ...ventanaUTC(desde, hasta, tzOffset),
    ...alcanceDelAlumno(nivel, tipo, curso, salon, campaign),
  });
  const offsetMs = tzOffset * 60 * 1000;
  const now = Date.now();
  const dias = new Set<string>();
  for (const e of events as any[]) {
    const t = eventDiaToUTC(e.dia).getTime();
    if ((t - now) / 60_000 < -PASADO_MAX_MIN) continue;
    // Día LOCAL del alumno: el inverso de ventanaUTC (UTC − offset).
    dias.add(new Date(t - offsetMs).toISOString().slice(0, 10));
  }
  return Array.from(dias).sort();
}

/**
 * Eventos disponibles para agendar desde el panel del alumno.
 *
 * Filtro MOSAICO: ver `alcanceDelAlumno`. SIN filtro Step/Jump ni ramas ESS
 * (motor LGS retirado — ver cabecera del archivo). Anota cupo, inscripción
 * previa y "Próximamente" (menos de 30 min).
 */
export async function getAvailableEvents(
  studentId: string,
  nivel: string,
  date: string,
  tipo?: string,
  tzOffset: number = 0,
  curso?: string,
  salon?: string,
  campaign?: string
) {
  // Ventana del día elegido en la zona horaria LOCAL del alumno.
  const { startDate, endDate } = ventanaUTC(date, date, tzOffset);

  const events = await CalendarioRepository.findEvents({
    startDate, endDate,
    ...alcanceDelAlumno(nivel, tipo, curso, salon, campaign),
  });

  // Get student's upcoming bookings to check for duplicates
  const upcoming = await BookingRepository.findUpcomingByStudentId(studentId, 100);
  const enrolledEventIds = new Set(
    upcoming.map((b: any) => b.eventoId || b.idEvento)
  );

  // Get timestamps of student's existing bookings within the same UTC window
  // as the events being shown. We compare by full ISO timestamp (not just the
  // hora field) so that a past booking at 00:00 doesn't shadow a future
  // event also at 00:00 on a different day.
  // Se consulta desde una hora antes del día: la clase que empezó justo antes
  // de medianoche todavía puede cruzarse con un evento de la primera hora.
  const desdeCruce = new Date(new Date(startDate).getTime() - 60 * 60 * 1000).toISOString();
  const booked = await BookingRepository.findBookedInRange(
    studentId, desdeCruce, endDate
  );
  const bookedTimestampsSet = new Set(booked.map((b) => b.ts));
  // Talleres y Olimpiadas MUESTRAN el evento que se cruza con una clase, con su
  // motivo, en vez de esconderlo: el selector pinta el día y el alumno tiene que
  // poder ver por qué no lo puede agendar. Los demás tipos siguen como siempre.
  const tipoUp = String(tipo || '').toUpperCase();
  const avisaCruce = tipoUp === 'CLUB' || tipoUp === 'OLIMPIADA';
  // Los agendamientos del día también dicen en qué eventos YA está inscrito: no
  // se depende sólo de `upcoming`, que corta en 100 y el alumno de un curso
  // trae todas sus clases precargadas.
  for (const b of booked) if (b.eventoId) enrolledEventIds.add(b.eventoId);

  const now = new Date();

  // Batch count enrollments for all events in a single query (avoids N+1 pool exhaustion)
  const eventIds = events.map((e: any) => e._id);
  const enrollmentCounts = await CalendarioRepository.countActiveEnrollmentsBatch(eventIds);

  // Annotate events (no DB calls inside the loop)
  const annotated = events.map((evt: any) => {
    const evtDate = eventDiaToUTC(evt.dia);
    const minutesUntil = (evtDate.getTime() - now.getTime()) / (1000 * 60);

    // Hard-filter: events more than 60 min in the past (claramente ya pasaron)
    if (minutesUntil < -PASADO_MAX_MIN) {
      return null;
    }

    const yaInscrito = enrolledEventIds.has(evt._id);

    // Same-moment exclusion: skip events at the exact same UTC timestamp as
    // an existing booking (prevents double-booking the same hour and day).
    //
    // El evento en el que el alumno YA está inscrito no entra en la regla: su
    // propio agendamiento tiene la misma hora que el evento, así que se escondía
    // en vez de salir marcado "Ya inscrito" y la lista quedaba vacía con el día
    // pintado en el selector.
    if (!avisaCruce && !yaInscrito && bookedTimestampsSet.has(evtDate.toISOString())) {
      return null;
    }

    // Choque de horario con OTRA clase del alumno, medido igual que en
    // `bookEvent`: lo que aquí se marca es exactamente lo que allá se rechaza.
    const evtFin = eventEndDate(evtDate, evt.tipo || evt.evento || '');
    // Si se cruza con varias, manda la que BLOQUEA (p.ej. otro taller): marcar
    // como permitido un cruce que `bookEvent` después rechaza engañaría al alumno.
    const cruces = avisaCruce && !yaInscrito
      ? booked.filter((b) => b.eventoId !== evt._id && agendamientoSeCruza(evtDate, evtFin, new Date(b.ts), b.tipo))
      : [];
    const cruce = cruces.find((b) => !crucePermitido(evt.tipo || evt.evento, b.tipo)) ?? cruces[0];

    const activeCount = enrollmentCounts.get(evt._id) ?? 0;
    const cupoLleno = evt.limiteUsuarios > 0 && activeCount >= evt.limiteUsuarios;

    // Event needs > 30 min advance to book; if closer, show as disabled so the student
    // can see the session existed today (important for students in different timezones)
    const tiempoInsuficiente = minutesUntil < BOOKING_MIN_ADVANCE_MINUTES;

    return {
      ...evt,
      inscritos: activeCount,
      cupoLleno,
      yaInscrito,
      tiempoInsuficiente,
      cruceHorario: !!cruce,
      // El taller se deja agendar encima de otra clase (con aviso); un cruce
      // con otro taller, o en una olimpiada, sigue bloqueando.
      crucePermitido: !!cruce && crucePermitido(evt.tipo || evt.evento, cruce.tipo),
      cruceCon: cruce ? { dia: cruce.ts, tipo: cruce.tipo, nombreEvento: cruce.nombreEvento } : null,
    };
  });

  return annotated.filter(Boolean);
}

/**
 * Book a student into an event with full validation:
 * 1. Event exists and is in the future
 * 2. Capacity not exceeded
 * 3. Not already enrolled
 * 4. Weekly session/club limits not exceeded
 * 5. No duplicate session on the same day
 */
export async function bookEvent(
  studentId: string,
  studentData: {
    primerNombre: string;
    primerApellido: string;
    numeroId: string;
    celular?: string;
    nivel?: string;
    step?: string;
    plataforma?: string;
  },
  eventId: string,
  /** Campaña, curso y salón del alumno (de su ficha, resueltos en el servidor). */
  alcance: AlumnoAlcance = {}
) {
  // 0. Verify student is not blocked (defensa en profundidad — la sesión
  //    JWT puede seguir activa después de inactivar al estudiante).
  //    Bloquea si CUALQUIERA de ACADEMICA o PEOPLE marca estadoInactivo=true.
  const inactivoCheck = await queryOne<{ inactivo: boolean }>(
    `SELECT (
       COALESCE((SELECT a."estadoInactivo"::boolean FROM "ACADEMICA" a WHERE a."_id" = $1 LIMIT 1), false)
       OR
       COALESCE((SELECT p."estadoInactivo" FROM "PEOPLE" p
                 WHERE p."numeroId" = $2 AND p."tipoUsuario" = 'BENEFICIARIO'
                 ORDER BY p."estadoInactivo" DESC NULLS LAST LIMIT 1), false)
     ) AS inactivo`,
    [studentId, studentData.numeroId || '']
  );
  if (inactivoCheck?.inactivo) {
    throw new ForbiddenError('Tu cuenta está inactiva. No puedes agendar clases. Por favor contacta al Área de Servicio.');
  }

  // 1. Get event
  const event = await CalendarioRepository.findByIdWithAdvisor(eventId);
  if (!event) throw new NotFoundError('Evento', eventId);

  // Los talleres de temporada se inscriben por HORARIO (Servicio › Talleres temporada),
  // nunca evento por evento: así se garantiza una inscripción por horario y la sala.
  if ((event as any).tallerSalaId) {
    throw new ValidationError('Este taller es de temporada: inscríbete desde "Talleres de Verano/Invierno".');
  }

  // 1b. Alcance — se valida AQUÍ y no sólo al armar la lista: la lista filtra lo
  //     que se OFRECE, pero quien envía el id de otro evento se saltaba el filtro.
  //     Desde el panel sólo se agendan Talleres y Olimpiadas (lo demás llega
  //     precargado o lo agenda el personal), y sólo los de SU campaña, curso y
  //     salón — la misma regla que usa la consulta de la lista.
  const tipoEvento = String(event.tipo || event.evento || '').toUpperCase();
  if (!(TIPOS_AGENDABLES_PANEL as readonly string[]).includes(tipoEvento)) {
    throw new ForbiddenError('Desde el panel sólo se pueden agendar talleres y olimpiadas.');
  }
  const fuera = motivoFueraDeAlcance(
    { campaign: event.campaign, curso: event.curso, salon: event.salon, tipo: tipoEvento },
    alcance
  );
  if (fuera) {
    throw new ForbiddenError(`Este evento no es para tu grupo (${fuera}). Consulta con el Área Académica.`);
  }

  // 2. Validate future date + 30 min advance
  const eventDate = eventDiaToUTC(event.dia);
  const now = new Date();
  const minutesUntil = (eventDate.getTime() - now.getTime()) / (1000 * 60);
  if (minutesUntil <= 0) {
    throw new ValidationError('No se puede agendar en un evento pasado');
  }
  if (minutesUntil < BOOKING_MIN_ADVANCE_MINUTES) {
    throw new ValidationError(`Debes agendar con al menos ${BOOKING_MIN_ADVANCE_MINUTES} minutos de anticipación`);
  }

  // 3-4. Cupo e inscripción previa: se comprueban DENTRO de la transacción que
  //      inserta, con el evento bloqueado (más abajo). Aquí sólo se adelanta el
  //      aviso para no hacer esperar a quien ya está inscrito.
  if (await BookingRepository.existsByStudentAndEvent(studentId, eventId)) {
    throw new ConflictError('Ya estás inscrito en este evento');
  }

  const eventTipo = event.tipo || event.evento || '';

  // NOTA MOSAICO: aquí vivían las reglas del motor LGS — "sesión pendiente",
  // límites semanales (2 SESSION / 3 CLUB / 1 TRAINING) y "una sesión por día".
  // Se RETIRARON (decisión de negocio 2026-07-23): con las sesiones del curso
  // PRECARGADAS por la aprobación, esas reglas bloqueaban cualquier agendamiento.
  // Talleres y Olimpiadas quedan sin límite semanal; los frena solo el cupo.

  // 5. Choque de horario: el alumno no puede quedar en dos eventos que se CRUCEN
  //    en el tiempo. Solape real por duración (NIVELACION=30 min, resto=60).
  //    EXCEPCIÓN (2026-09-30): un TALLER sí puede agendarse encima de otra clase
  //    —se conecta con dos dispositivos—, así que para él sólo cuenta el cruce
  //    con OTRO taller (`crucePermitido`). Las olimpiadas y el resto no cambian.
  const eventStart = eventDiaToUTC(event.dia);
  const eventEnd = eventEndDate(eventStart, eventTipo);
  const esTaller = String(eventTipo).toUpperCase() === 'CLUB';
  const conflicto = await BookingRepository.findScheduleConflict(
    studentId, eventStart.toISOString(), eventEnd.toISOString(), esTaller ? 'CLUB' : undefined
  );
  if (conflicto) {
    throw new ConflictError(
      `Ya tienes una clase agendada que se cruza con este horario` +
      (conflicto.nombreEvento ? ` (${conflicto.nombreEvento})` : '')
    );
  }

  // 6. Create booking
  const bookingData: Record<string, any> = {
    _id: ids.booking(),
    eventoId: eventId,
    idEvento: eventId,
    studentId: studentId,
    idEstudiante: studentId,
    primerNombre: studentData.primerNombre,
    primerApellido: studentData.primerApellido,
    numeroId: studentData.numeroId,
    celular: studentData.celular || '',
    plataforma: studentData.plataforma || null,
    nivel: event.nivel || event.tituloONivel || studentData.nivel,
    step: event.step || studentData.step,
    advisor: event.advisor,
    fecha: event.dia,
    fechaEvento: event.dia,
    hora: event.hora,
    tipo: eventTipo,
    tipoEvento: eventTipo,
    linkZoom: event.linkZoom,
    nombreEvento: event.nombreEvento || event.titulo,
    tituloONivel: event.tituloONivel || event.nivel,
    asistio: false,
    asistencia: false,
    participacion: false,
    noAprobo: false,
    cancelo: false,
    agendadoPor: studentData.primerNombre + ' ' + studentData.primerApellido,
    agendadoPorEmail: '',
    agendadoPorRol: 'ESTUDIANTE',
    fechaAgendamiento: new Date().toISOString(),
    origen: 'PANEL_EST',
  };

  // 7. Cupo + duplicado + alta + contador, ATÓMICOS. El evento se bloquea
  //    (FOR UPDATE) antes de contar: sin el bloqueo, dos alumnos que toman el
  //    último lugar en el mismo instante lo leen libre los dos y entran ambos.
  return transaction(async (client) => {
    await client.query(`SELECT 1 FROM "CALENDARIO" WHERE "_id" = $1 FOR UPDATE`, [eventId]);
    const { rows: [cnt] } = await client.query(
      `SELECT COUNT(*)::int AS n FROM "ACADEMICA_BOOKINGS"
        WHERE ("eventoId" = $1 OR "idEvento" = $1) AND "cancelo" = false`, [eventId]
    );
    const limite = Number(event.limiteUsuarios) || 0;
    if (limite > 0 && Number(cnt?.n || 0) >= limite) {
      throw new ConflictError('El evento está lleno');
    }
    const { rows: dup } = await client.query(
      `SELECT 1 FROM "ACADEMICA_BOOKINGS"
        WHERE ("idEstudiante" = $1 OR "studentId" = $1)
          AND ("eventoId" = $2 OR "idEvento" = $2) AND "cancelo" = false LIMIT 1`,
      [studentId, eventId]
    );
    if (dup.length) throw new ConflictError('Ya estás inscrito en este evento');

    const columns = Object.keys(bookingData);
    const { rows: [booking] } = await client.query(
      `INSERT INTO "ACADEMICA_BOOKINGS" (${columns.map((c) => `"${c}"`).join(', ')}, "_createdDate", "_updatedDate")
       VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')}, NOW(), NOW())
       RETURNING *`,
      Object.values(bookingData)
    );
    await client.query(
      `UPDATE "CALENDARIO" SET "inscritos" = COALESCE("inscritos", 0) + 1, "_updatedDate" = NOW() WHERE "_id" = $1`,
      [eventId]
    );
    return booking;
  });
}

/**
 * Cancel a student's booking (soft cancel).
 * Validates ownership and the 60-minute cancellation deadline.
 */
export async function cancelBooking(studentId: string, bookingId: string) {
  // 1. Find booking
  const booking = await BookingRepository.findBookingById(bookingId);
  if (!booking) throw new NotFoundError('Booking', bookingId);

  // 2. Verify ownership
  if (booking.studentId !== studentId && booking.idEstudiante !== studentId) {
    throw new ForbiddenError('No puedes cancelar un booking que no es tuyo');
  }

  // 3. Check not already cancelled
  if (booking.cancelo === true) {
    throw new ConflictError('Este booking ya fue cancelado');
  }

  // 4. Check cancellation deadline (60 min before event)
  const eventDate = new Date(booking.fechaEvento);
  const now = new Date();
  const minutesUntilEvent = (eventDate.getTime() - now.getTime()) / (1000 * 60);

  if (minutesUntilEvent < CANCEL_DEADLINE_MINUTES) {
    throw new ValidationError(
      `No se puede cancelar con menos de ${CANCEL_DEADLINE_MINUTES} minutos de anticipación`
    );
  }

  // 5. Cancel
  const cancelled = await BookingRepository.cancelBooking(bookingId);

  // 6. Decrement inscritos
  const eventId = booking.eventoId || booking.idEvento;
  if (eventId) {
    await CalendarioRepository.decrementInscritos(eventId);
  }

  return { cancelled: true, booking: cancelled };
}
