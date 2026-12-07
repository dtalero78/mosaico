/**
 * Enrollment Service
 *
 * Business logic for enrolling/unenrolling students in events.
 */

import 'server-only';
import { CalendarioRepository } from '@/repositories/calendar.repository';
import { BookingRepository } from '@/repositories/booking.repository';
import { ValidationError, NotFoundError, ConflictError, AppError } from '@/lib/errors';
import { ids } from '@/lib/id-generator';
import { eventEndDate } from '@/lib/event-duration';
import { registrarSolicitudPorAgendamientoDirecto } from '@/services/nivelacion.service';
import { esEventoWelcome, puedeAgendarOtroWelcome, mensajeTopeWelcome } from '@/lib/welcome-intentos';
import { fichaDePersonaSql } from '@/lib/ficha-academica';

interface EnrollInput {
  eventId: string;
  studentIds: string[];
  agendadoPor?: string;
  agendadoPorEmail?: string;
  agendadoPorRol?: string;
  /**
   * Rol REAL de la sesión (no se acepta del body — viene del route handler).
   * Se usa para validar el bypass de estudiantes INACTIVOS: solo SUPER_ADMIN o ADMIN.
   */
  sessionRole?: string;
  /**
   * El usuario marcó "Autorizo el sobrecupo" en el modal. Sólo tiene efecto si
   * además TIENE el permiso — eso lo comprueba el route handler, no el body.
   */
  autorizarSobrecupo?: boolean;
  /** Quién autorizó (correo de la sesión), para dejarlo en el agendamiento. */
  autorizadoPor?: string;
  /**
   * Agendamiento MASIVO que crea su propio evento (Recuperación al salón,
   * Nivelaciones › Gestión de grupo): ahí el límite lo acaba de elegir quien
   * agenda y no se le interrumpe con el modal — conserva el comportamiento de
   * siempre para los roles que se saltaban el cupo.
   */
  masivo?: boolean;
  /** Sólo la Graduación: convoca también a alumnos inactivos por el cierre de su curso. */
  permitirInactivos?: boolean;
  /**
   * Nivelación que PREVALECE: si el alumno tiene otra clase que se cruza, se cancela
   * ESE agendamiento (sólo para él; el evento sigue) y se agenda la nivelación. Sin
   * esta marca el cruce se rechaza con el detalle (`cruce_nivelacion`) para que quien
   * agenda lo confirme.
   */
  cancelarCruces?: boolean;
}

const ROLES_SIN_LIMITE_CAPACIDAD = ['COORDINADOR_ACADEMICO', 'SERVICIO_JEFE', 'SUPER_ADMIN', 'ADMIN', 'ADMINISTRACION_JEFE'];

/** Error de cupo con el detalle que el modal necesita para explicarlo. */
export class SobrecupoError extends ConflictError {
  constructor(limite: number, ocupados: number, agendar: number) {
    super(
      `El evento está lleno (${ocupados} de ${limite}). Agendar ${agendar} lo dejaría en ${ocupados + agendar}.`,
      { tipo: 'sobrecupo', limite, ocupados, agendar, sobran: ocupados + agendar - limite }
    );
  }
}

/**
 * Enroll multiple students in an event.
 * Checks capacity, creates bookings, and updates inscritos count.
 */
export async function enrollStudents(input: EnrollInput) {
  if (!input.studentIds || input.studentIds.length === 0) {
    throw new ValidationError('At least one studentId is required');
  }

  // Get event and check capacity
  const event = await CalendarioRepository.findByIdWithAdvisor(input.eventId);
  if (!event) throw new NotFoundError('Event', input.eventId);

  // ── Cupo ──────────────────────────────────────────────────────────────────
  // Se cuentan los AGENDAMIENTOS VIVOS, no el contador guardado del evento: el
  // contador se desincroniza y aquí se decide si alguien entra o no.
  //
  // Y se mira cuántos lugares QUEDAN frente a cuántos se van a agendar. Antes la
  // pregunta era "¿queda al menos uno?" y se hacía UNA vez para todo el grupo:
  // con 12 de 13 ocupados, agendar 5 pasaba el control y dejaba 17.
  //
  // El conteo se hace DENTRO de la transacción que inserta, con el evento
  // bloqueado (`verificarCupo`, más abajo): contado aquí afuera, dos personas que
  // agendan a la vez el último lugar lo leían libre las dos. Aquí sólo se
  // adelanta el aviso (sin bloquear) para no cargar alumnos si ya no cabe.
  const limite = Number(event.limiteUsuarios) || 0;
  // Los agendamientos MASIVOS que crean su propio evento conservan el
  // comportamiento de siempre: el límite lo acaba de elegir quien agenda.
  const bypassMasivo = input.masivo && ROLES_SIN_LIMITE_CAPACIDAD.includes(input.agendadoPorRol || '');
  const verificarCupo = (ocupados: number) => {
    if (limite > 0 && ocupados + input.studentIds.length > limite && !bypassMasivo && !input.autorizarSobrecupo) {
      throw new SobrecupoError(limite, ocupados, input.studentIds.length);
    }
  };
  if (limite > 0) verificarCupo(await CalendarioRepository.countActiveEnrollments(input.eventId));

  // Fetch all students - try PEOPLE first with JOIN to ACADEMICA to get canonical ACADEMICA _id.
  // Using ACADEMICA _id is critical: historical bookings use ACADEMICA _id, not PEOPLE _id.
  // Incluimos estadoInactivo de PEOPLE y ACADEMICA por separado: bloqueamos si CUALQUIERA está inactivo.
  const { queryMany } = await import('@/lib/postgres');
  let students = await queryMany(
    `SELECT DISTINCT ON (COALESCE(a."_id", p."_id")) COALESCE(a."_id", p."_id") as "_id",
            COALESCE(p."numeroId", a."numeroId") as "numeroId",
            COALESCE(p."primerNombre", a."primerNombre") as "primerNombre",
            COALESCE(p."primerApellido", a."primerApellido") as "primerApellido",
            p."celular",
            COALESCE(p."plataforma", a."plataforma") as "plataforma",
            COALESCE(a."nivel", p."nivel") as "nivel",
            COALESCE(a."step", p."step") as "step",
            p."estadoInactivo" as "peopleEstadoInactivo",
            a."estadoInactivo"::boolean as "academicaEstadoInactivo"
     FROM "PEOPLE" p
     LEFT JOIN "ACADEMICA" a ON ${fichaDePersonaSql('a', 'p')}
     WHERE p."_id" = ANY($1::text[])`,
    [input.studentIds]
  );

  // If not found in PEOPLE, the IDs might be ACADEMICA IDs - look up via ACADEMICA JOIN PEOPLE
  if (students.length < input.studentIds.length) {
    const foundIds = new Set(students.map((s: any) => s._id));
    const missingIds = input.studentIds.filter(id => !foundIds.has(id));
    if (missingIds.length > 0) {
      // ORDER BY prioriza BENEFICIARIO sobre TITULAR cuando hay duplicados
      // en PEOPLE con el mismo numeroId (caso "titular es también beneficiario").
      // Sin este ORDER BY, Postgres elegía arbitrariamente y a veces traía
      // el TITULAR (que puede tener estadoInactivo=true cuando su contrato
      // venció), bloqueando agendamientos del estudiante real (BENEFICIARIO).
      // Mismo patrón que student.service.ts usa para JOIN ACADEMICA-PEOPLE.
      const academicStudents = await queryMany(
        `SELECT DISTINCT ON (a."_id") a."_id",
                COALESCE(p."numeroId", a."numeroId") as "numeroId",
                COALESCE(p."primerNombre", a."primerNombre") as "primerNombre",
                COALESCE(p."primerApellido", a."primerApellido") as "primerApellido",
                p."celular",
                COALESCE(p."plataforma", a."plataforma") as "plataforma",
                COALESCE(a."nivel", p."nivel") as "nivel",
                COALESCE(a."step", p."step") as "step",
                p."estadoInactivo" as "peopleEstadoInactivo",
                a."estadoInactivo"::boolean as "academicaEstadoInactivo"
         FROM "ACADEMICA" a
         LEFT JOIN "PEOPLE" p ON ${fichaDePersonaSql('a', 'p')}
         WHERE a."_id" = ANY($1::text[])
         ORDER BY a."_id",
                  CASE WHEN p."tipoUsuario" IN ('BENEFICIARIO','BENEFICIARIA') THEN 0 ELSE 1 END,
                  p."_createdDate" ASC NULLS LAST`,
        [missingIds]
      );
      students = [...students, ...academicStudents];
    }
  }

  if (students.length === 0) {
    throw new NotFoundError('Students', input.studentIds.join(', '));
  }

  // Bloqueo de estudiantes INACTIVOS — solo SUPER_ADMIN o ADMIN pueden bypasear.
  // sessionRole viene SIEMPRE del route handler (nunca del body) — no spoofeable.
  //
  // Se bloquea SOLO por PEOPLE.estadoInactivo (la autoridad del contrato). En
  // MOSAICO un beneficiario APROBADO nace con PEOPLE activa pero ACADEMICA y login
  // inactivos hasta 1 semana antes del curso (cron activate-academica) — y su
  // sesión WELCOME es PRE-curso, así que hay que poder agendarla en ese estado.
  // Los bloqueos reales (contrato vencido, OnHold, retractado, toggle) apagan
  // SIEMPRE PEOPLE también, así que ese caso sigue bloqueado. (Verificado: los
  // PEOPLE-activa/ACADEMICA-inactiva son todos 'Aprobado' pre-curso.)
  const canBypassInactive = input.permitirInactivos === true || input.sessionRole === 'SUPER_ADMIN' || input.sessionRole === 'ADMIN';
  if (!canBypassInactive) {
    const inactivos = students.filter((s: any) => s.peopleEstadoInactivo === true);
    if (inactivos.length > 0) {
      const detalle = inactivos
        .map((s: any) => `${s.primerNombre || ''} ${s.primerApellido || ''} (${s.numeroId || s._id})`.trim())
        .join(', ');
      throw new ValidationError(
        `No se puede agendar para estudiante(s) con estado INACTIVO: ${detalle}. Consulte el Área de Servicio.`
      );
    }
  }

  // Create bookings inside a transaction so INSERT + incrementInscritos are atomic.
  // This prevents "ghost bookings" where INSERT succeeds but incrementInscritos fails.
  const { transaction } = await import('@/lib/postgres');
  const bookings: any[] = [];
  let canceladas: any[] = [];

  await transaction(async (client) => {
    // NIVELACIÓN: los cruces con otras clases se avisan y, si quien agenda confirma que
    // la nivelación prevalece, se cancela ese agendamiento (sólo el de este alumno).
    // La GRADUACIÓN prevalece siempre (acto de cierre del curso): cancela sin preguntar
    // lo que se le cruce, salvo otra graduación.
    const tipoEvento = String(event.tipo || event.evento || '').toUpperCase();
    const prevalece = tipoEvento === 'NIVELACION' || tipoEvento === 'GRADUACION';
    const cancelarSinPreguntar = tipoEvento === 'GRADUACION';
    if (prevalece) {
      const ini = new Date(event.dia);
      const fin = eventEndDate(ini, event.tipo || event.evento || '', event.nombreEvento, (event as any).duracionMin);
      const cruces: any[] = [];
      for (const st of students) {
        const { rows } = await client.query(
          `SELECT b."_id" AS "bookingId", COALESCE(b."eventoId", b."idEvento") AS "eventoId", b."nombreEvento",
                  COALESCE(b."tipo", b."tipoEvento", '') AS tipo, b."fechaEvento"::text AS ts
             FROM "ACADEMICA_BOOKINGS" b
            WHERE (b."idEstudiante" = $1 OR b."studentId" = $1)
              AND b."cancelo" = false
              AND COALESCE(b."eventoId", b."idEvento") <> $4
              AND UPPER(COALESCE(b."tipo", b."tipoEvento", '')) <> $5
              AND b."fechaEvento" < $3::timestamptz
              AND b."fechaEvento" + interval '60 minutes' > $2::timestamptz`,
          [st._id, ini.toISOString(), fin.toISOString(), input.eventId, tipoEvento]);
        for (const r of rows) {
          cruces.push({
            bookingId: r.bookingId, eventoId: r.eventoId, studentId: st._id,
            alumno: `${st.primerNombre || ''} ${st.primerApellido || ''}`.trim(),
            evento: r.nombreEvento || r.tipo || 'Clase', tipo: r.tipo, fecha: new Date(r.ts).toISOString(),
          });
        }
      }
      if (cruces.length) {
        if (!input.cancelarCruces && !cancelarSinPreguntar) {
          throw new AppError(
            'Hay alumnos con otra clase en el mismo horario: confirma si la nivelación prevalece.',
            409, 'CRUCE_NIVELACION', { tipo: 'cruce_nivelacion', cruces });
        }
        for (const c of cruces) {
          await client.query(`UPDATE "ACADEMICA_BOOKINGS" SET "cancelo" = true, "_updatedDate" = NOW() WHERE "_id" = $1`, [c.bookingId]);
          if (c.eventoId) {
            await client.query(`UPDATE "CALENDARIO" SET "inscritos" = GREATEST(COALESCE("inscritos",0) - 1, 0), "_updatedDate" = NOW() WHERE "_id" = $1`, [c.eventoId]);
          }
        }
        console.log(`[enroll] nivelación ${input.eventId}: canceladas ${cruces.length} clase(s) que se cruzaban, por ${input.agendadoPorEmail || 'desconocido'}`);
        canceladas = cruces;
      }
    }
    // Cupo con el evento BLOQUEADO: quien llegue a la vez espera aquí y cuenta
    // después, ya con estos agendamientos dentro.
    if (limite > 0) {
      await client.query(`SELECT 1 FROM "CALENDARIO" WHERE "_id" = $1 FOR UPDATE`, [input.eventId]);
      const { rows: [cnt] } = await client.query(
        `SELECT COUNT(*)::int AS n FROM "ACADEMICA_BOOKINGS"
          WHERE ("eventoId" = $1 OR "idEvento" = $1) AND "cancelo" = false`, [input.eventId]
      );
      verificarCupo(Number(cnt?.n || 0));
    }
    for (const student of students) {
      // Check duplicate inside transaction using the transaction client
      const dupCheck = await client.query(
        `SELECT 1 FROM "ACADEMICA_BOOKINGS"
         WHERE ("idEstudiante" = $1 OR "studentId" = $1)
           AND ("eventoId" = $2 OR "idEvento" = $2)
           AND "cancelo" = false
         LIMIT 1`,
        [student._id, input.eventId]
      );
      if (dupCheck.rows.length > 0) {
        throw new ConflictError(`El estudiante ya está inscrito en este evento`);
      }

      // Tope de bienvenidas: máximo 2 agendamientos WELCOME (sin cancelados), para
      // todos los roles. Quien faltó a la segunda recibe el video (Servicio ›
      // Welcome Session › Video Welcome). Se cuenta DENTRO de la transacción.
      if (esEventoWelcome(event as any)) {
        const agendados = await BookingRepository.contarWelcomeAgendados(student._id, client);
        if (!puedeAgendarOtroWelcome(agendados)) {
          throw new ValidationError(mensajeTopeWelcome(`${student.primerNombre || ''} ${student.primerApellido || ''}`));
        }
      }

      // REGLA MOSAICO (prevalece, sin bypass): el alumno no puede quedar en dos
      // eventos que se CRUCEN en el tiempo — también cuando lo agenda un admin.
      // Solape real por duración (NIVELACION=30 min, resto=60).
      // EXCEPCIÓN (2026-09-30), la misma del panel del alumno (`crucePermitido`):
      // un TALLER puede quedar encima de otra clase; sólo choca con otro taller.
      const evStart = new Date(event.dia);
      const evEnd = eventEndDate(evStart, event.tipo || event.evento || '', event.nombreEvento, (event as any).duracionMin);
      const esTaller = String(event.tipo || event.evento || '').toUpperCase() === 'CLUB';
      const overlap = await client.query(
        `SELECT b."nombreEvento", b."fechaEvento"::text AS ts
         FROM "ACADEMICA_BOOKINGS" b
         WHERE (b."idEstudiante" = $1 OR b."studentId" = $1)
           AND b."cancelo" = false
           AND b."fechaEvento" < $3::timestamptz
           AND b."fechaEvento" + (INTERVAL '1 minute' * COALESCE(
                 (SELECT ce."duracionMin" FROM "CALENDARIO" ce WHERE ce."_id" = COALESCE(b."eventoId", b."idEvento")),
                 CASE WHEN UPPER(COALESCE(b."tipo", b."tipoEvento", '')) IN ('NIVELACION','GRADUACION') THEN 30 ELSE 60 END)) > $2::timestamptz
           AND ($4::boolean = false OR UPPER(COALESCE(b."tipo", b."tipoEvento", '')) = 'CLUB')
         LIMIT 1`,
        [student._id, evStart.toISOString(), evEnd.toISOString(), esTaller]
      );
      if (overlap.rows.length > 0) {
        const c = overlap.rows[0];
        throw new ConflictError(
          `${student.primerNombre} ${student.primerApellido} ya tiene una clase que se cruza con este horario` +
          (c.nombreEvento ? ` (${c.nombreEvento})` : '')
        );
      }
      const bookingData: Record<string, any> = {
        _id: ids.booking(),
        eventoId: input.eventId,
        idEvento: input.eventId,
        studentId: student._id,
        idEstudiante: student._id,
        primerNombre: student.primerNombre,
        primerApellido: student.primerApellido,
        numeroId: student.numeroId,
        celular: student.celular,
        plataforma: student.plataforma || null,
        nivel: event.nivel || event.tituloONivel || student.nivel,
        step: event.step || event.nombreEvento || student.step,
        advisor: event.advisor,
        fecha: event.dia,
        fechaEvento: event.dia,
        hora: event.hora,
        tipo: event.tipo || event.evento,
        tipoEvento: event.tipo || event.evento,
        linkZoom: event.linkZoom,
        nombreEvento: event.nombreEvento || event.titulo,
        tituloONivel: event.tituloONivel,
        asistio: false,
        asistencia: false,
        participacion: false,
        noAprobo: false,
        cancelo: false,
        agendadoPor: input.agendadoPor || '',
        agendadoPorEmail: input.agendadoPorEmail || '',
        agendadoPorRol: input.agendadoPorRol || '',
        fechaAgendamiento: new Date().toISOString(),
        origen: 'POSTGRES',
        // Queda en el agendamiento y no en el evento: un mismo evento puede
        // tener unos dentro del cupo y otros por encima.
        sobrecupoAutorizadoPor: input.autorizarSobrecupo ? (input.autorizadoPor || input.agendadoPorEmail || '') : null,
        sobrecupoAutorizadoEn: input.autorizarSobrecupo ? new Date().toISOString() : null,
      };

      const columns = Object.keys(bookingData);
      const values = Object.values(bookingData);
      const placeholders = columns.map((_, i) => `$${i + 1}`).join(', ');
      const columnList = columns.map((c) => `"${c}"`).join(', ');
      const result = await client.query(
        `INSERT INTO "ACADEMICA_BOOKINGS" (${columnList}, "_createdDate", "_updatedDate")
         VALUES (${placeholders}, NOW(), NOW())
         RETURNING *`,
        values
      );
      if (result.rows[0]) bookings.push(result.rows[0]);
    }

    if (bookings.length > 0) {
      await client.query(
        `UPDATE "CALENDARIO" SET "inscritos" = "inscritos" + $1, "_updatedDate" = NOW() WHERE "_id" = $2`,
        [bookings.length, input.eventId]
      );

      // NIVELACIÓN: el módulo se mueve por la SOLICITUD de ACADEMICA, no por el
      // agendamiento. Agendar directo (calendario, ficha) sin solicitud dejaba al
      // alumno fuera de Pendientes y sin poder confirmar. Aquí se aprueba la que
      // esté pedida o se crea si no hay — en la misma transacción. Para los que
      // llegan por Gestión de grupo (ya aprobados) no hace nada.
      if (String(event.tipo || event.evento || '').toUpperCase() === 'NIVELACION') {
        await registrarSolicitudPorAgendamientoDirecto(client, {
          eventoId: input.eventId,
          academicaIds: bookings.map((b) => b.idEstudiante || b.studentId).filter(Boolean),
          agendadoPor: input.agendadoPor || null,
          agendadoPorEmail: input.agendadoPorEmail || null,
        });
      }
    }
  });

  return {
    bookings,
    enrolled: bookings.length,
    cancelados: canceladas,
  };
}

/**
 * Da de baja de una graduación a los alumnos que ya no caen en su alcance: el
 * agendamiento se marca cancelado (queda la huella) y se descuenta el contador.
 */
export async function unenrollGraduacion(eventId: string, bookingIds: string[]) {
  if (bookingIds.length === 0) return { retirados: 0 };
  const { transaction } = await import('@/lib/postgres');
  return transaction(async (client) => {
    const r = await client.query(
      `UPDATE "ACADEMICA_BOOKINGS" SET "cancelo" = true, "_updatedDate" = NOW()
        WHERE "_id" = ANY($1::text[]) AND "cancelo" = false RETURNING "_id"`,
      [bookingIds],
    );
    const n = r.rowCount ?? 0;
    if (n > 0) {
      await client.query(
        `UPDATE "CALENDARIO" SET "inscritos" = GREATEST(COALESCE("inscritos",0) - $1, 0), "_updatedDate" = NOW() WHERE "_id" = $2`,
        [n, eventId],
      );
    }
    return { retirados: n };
  });
}

/**
 * Unenroll a student from an event.
 */
export async function unenrollStudent(bookingId: string, eventId: string) {
  const deleted = await BookingRepository.deleteEnrollment(bookingId);
  if (!deleted) throw new NotFoundError('Booking', bookingId);

  await CalendarioRepository.decrementInscritos(eventId);
  return { deleted: true };
}
