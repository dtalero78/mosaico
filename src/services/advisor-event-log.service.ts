/**
 * AdvisorEventLog Service — Ctrl Horas
 *
 * Lógica de negocio:
 *   - Vista mensual del advisor: vigentes (CALENDARIO) + históricos (LOG)
 *   - Edición de timeout / notasadvisor por el advisor (con reglas temporales)
 *   - Cierre de sesión por el advisor (botón "Registrar Sesión")
 *
 * Reglas temporales para edición:
 *   - Editable desde: NOW >= fechaEvento + 30 min
 *   - Editable hasta: sesionCerrada=false (una vez cerrada → solo lectura)
 *   - Histórico (Canceled/Suspended) → siempre solo lectura
 *
 * Validaciones de timeout:
 *   - Formato militar "HH:MM" (00:00 a 23:59)
 *   - timeout > horaInicio (no puede salir antes de empezar)
 *
 * Permisos:
 *   - El advisor solo puede tocar SUS eventos (validado por email vs ADVISORS)
 *   - Admin puede consultar pero NO editar (la edición es del advisor)
 */

import 'server-only';
import { query, queryOne, queryMany } from '@/lib/postgres';
import { ValidationError, ForbiddenError, NotFoundError } from '@/lib/errors';
import { AdvisorEventLogRepository, AdvisorEventLogRow } from '@/repositories/advisor-event-log.repository';
import { AdvisorNotesAuditRepository } from '@/repositories/advisor-notes-audit.repository';
import { getSessionWindow, REGISTER_CLOSE_MIN } from '@/lib/session-window';
import { estaAutorizado, marcarAutorizacionUsada } from '@/services/autorizacion-gestion.service';
import { eventDurationMin } from '@/lib/event-duration';

/**
 * Horas que vale un evento para el guía = su duración, redondeada HACIA ARRIBA a la
 * media hora: 60 min = 1 h, 30 min = 0,5 h, bloque de sábado de 2 h = 2 h,
 * **clase de 50 min (DANSHI/SENPAI) = 1 h** (decisión del usuario), 2 h 30 = 2,5 h.
 * Misma fuente que la hora de fin del calendario (`eventDurationMin`): duración propia
 * del evento → horario del curso (`nombreEvento`) → tipo.
 */
export function horasDeEvento(tipo?: string | null, horario?: string | null, duracionMin?: number | null): number {
  return Math.ceil(eventDurationMin(tipo, horario, duracionMin) / 30) / 2;
}

const TIMEOUT_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;
const EDIT_WINDOW_MIN_MINUTES = 20;
const TZ_REGEX = /^[A-Za-z_]+\/[A-Za-z_+\-0-9]+(\/[A-Za-z_+\-0-9]+)?$/;

/**
 * Valores válidos para CALENDARIO.motivoCierre.
 * `AUTORIZADO` = la cerró el propio guía FUERA de plazo, con la autorización de
 * Coordinación (columna "Autoriza" de Procesos sin gestión). Es un cierre del
 * guía —no suma a "Gestión Coordinación"— pero se distingue de uno hecho a tiempo.
 */
export type MotivoCierre = 'NORMAL' | 'SIN_ASISTENTES' | 'GESTION_COORDINADOR' | 'AUTORIZADO';

/**
 * Ventana del evento para quien actúa. Si al guía ya se le venció, se consulta si
 * Coordinación autorizó ESA sesión; la consulta sólo se hace en ese caso, así el
 * camino normal (dentro de plazo, o coordinador) no paga una lectura de más.
 */
async function ventanaConAutorizacion(eventoId: string, dia: Date, sessionRole?: string) {
  const ws = getSessionWindow(dia, sessionRole, new Date());
  if (ws.isCoordinator || !ws.isExpired) return ws;
  if (!(await estaAutorizado('SESION', eventoId))) return ws;
  return getSessionWindow(dia, sessionRole, new Date(), true);
}

// ────────────────────────────── tipos ──────────────────────────────

export interface VigenteRow {
  source: 'CALENDARIO';
  eventoId: string;
  /** UUID común para hermanos del grupo compartido (NULL si es evento normal).
   *  Usado por AdvisorDashboard y Ctrl Horas para deduplicar KPIs ("any closed → Effective"). */
  eventoCompartidoId: string | null;
  fechaEvento: string;
  horaInicio: string | null;
  tipo: string | null;
  nivel: string | null;
  step: string | null;
  tituloEvento: string | null;
  /** Horas que vale el evento = duración real / 60 (ver `horasDeEvento`). */
  horas: number;
  /** Duración exacta en minutos (para proponer la hora de fin como Time Out). */
  duracionMin: number;
  observacionesEvento: string | null;   // del admin (CALENDARIO.observaciones)
  timeout: string | null;
  notasadvisor: string | null;
  sesionCerrada: boolean;
  fechaCierreSesion: string | null;
  inscritos: number;
  asistieron: number;
  absent: number;                        // calculado: inscritos - asistieron
  estado: 'Conducted';
  canEdit: boolean;                      // computado a partir de las reglas temporales
  editReason: string | null;             // si !canEdit, explica por qué
}

export interface HistoricoRow {
  source: 'LOG';
  logId: string;
  eventoId: string;
  fechaEvento: string;
  horaInicio: string | null;
  tipo: string | null;
  nivel: string | null;
  step: string | null;
  tituloEvento: string | null;
  timeout: string | null;
  notasadvisor: string | null;
  estado: 'Canceled' | 'Suspended';
  canceladoPor: string;
  fechaTransicion: string;
  motivoTransicion: string | null;
}

export interface MonthlyView {
  advisorId: string;
  year: number;
  month: number;                  // 1-12
  vigentes: VigenteRow[];
  historicos: HistoricoRow[];
}

// ────────────────────────────── helpers ──────────────────────────────

function monthRange(year: number, month: number): { fromISO: string; toISO: string } {
  // [first day of month, first day of next month)
  const from = new Date(Date.UTC(year, month - 1, 1));
  const to   = new Date(Date.UTC(year, month, 1));
  return { fromISO: from.toISOString(), toISO: to.toISOString() };
}

/**
 * Decide si el advisor puede editar timeout/notasadvisor de un evento vigente.
 * Reglas:
 *   - fechaEvento debe haber comenzado hace al menos 30 min
 *   - sesionCerrada debe ser false
 */
function computeEditability(
  fechaEvento: Date,
  sesionCerrada: boolean,
): { canEdit: boolean; editReason: string | null } {
  if (sesionCerrada) return { canEdit: false, editReason: 'La sesión ya fue registrada (cerrada).' };
  const now = Date.now();
  const eventStart = fechaEvento.getTime();
  const elapsedMin = (now - eventStart) / (1000 * 60);
  if (elapsedMin < EDIT_WINDOW_MIN_MINUTES) {
    return {
      canEdit: false,
      editReason: `Disponible 20 min después del inicio del evento (faltan ${Math.ceil(EDIT_WINDOW_MIN_MINUTES - elapsedMin)} min).`,
    };
  }
  return { canEdit: true, editReason: null };
}

/**
 * Resuelve el ADVISORS._id a partir del email de sesión.
 * Cero matches → null. Múltiples → primero por orden alfabético (defensivo).
 */
async function resolveAdvisorIdByEmail(email: string): Promise<string | null> {
  const row = await queryOne<{ _id: string }>(
    `SELECT "_id" FROM "GUIAS" WHERE LOWER("email") = LOWER($1) LIMIT 1`,
    [email],
  );
  return row?._id ?? null;
}

// ────────────────────────────── API pública ──────────────────────────────

/**
 * Vista mensual del advisor: une eventos vigentes (CALENDARIO) con históricos (LOG).
 * Agrupa counts de inscritos/asistieron en una sola query por eficiencia.
 */
export async function buildMonthlyView(
  advisorId: string,
  year: number,
  month: number,
): Promise<MonthlyView> {
  const { fromISO, toISO } = monthRange(year, month);

  // Nota perf: el LATERAL JOIN usa `b."eventoId" = c._id OR b."idEvento" = c._id`
  // en vez de `COALESCE(b."eventoId", b."idEvento") = c._id` porque COALESCE
  // dentro de WHERE bloquea el uso de índices (idx_bookings_evento y
  // idx_bookings_idevento), forzando Seq Scan sobre los 160k bookings por
  // cada evento del mes. Con OR, Postgres usa BitmapOr y combina ambos índices.
  const vigentesRows = await queryMany<any>(
    `SELECT
       c."_id"                AS "eventoId",
       c."dia"                AS "fechaEvento",
       c."hora"               AS "horaInicio",
       c."tipo",
       c."nivel",
       c."step",
       COALESCE(c."tituloONivel", c."titulo", c."nombreEvento") AS "tituloEvento",
       c."nombreEvento"       AS "horarioEvento",
       c."duracionMin",
       c."observaciones"      AS "observacionesEvento",
       c."timeout",
       c."notasadvisor",
       COALESCE(c."sesionCerrada", false) AS "sesionCerrada",
       c."fechaCierreSesion",
       c."eventoCompartidoId",
       COALESCE(agg."inscritos",  0) AS "inscritos",
       COALESCE(agg."asistieron", 0) AS "asistieron"
     FROM "CALENDARIO" c
     LEFT JOIN LATERAL (
       SELECT
         COUNT(*) FILTER (WHERE b."cancelo" IS NOT TRUE) AS "inscritos",
         COUNT(*) FILTER (WHERE b."asistio" = true)      AS "asistieron"
       FROM "ACADEMICA_BOOKINGS" b
       WHERE b."eventoId" = c."_id" OR b."idEvento" = c."_id"
     ) agg ON true
     WHERE c."advisor" = $1
       AND c."dia" >= $2::timestamptz
       AND c."dia" <  $3::timestamptz
     ORDER BY c."dia" ASC, c."hora" ASC`,
    [advisorId, fromISO, toISO],
  );

  const vigentes: VigenteRow[] = vigentesRows.map(r => {
    const fechaEvt = new Date(r.fechaEvento);
    const sesionCerrada = r.sesionCerrada === true;
    const { canEdit, editReason } = computeEditability(fechaEvt, sesionCerrada);
    const inscritos  = Number(r.inscritos ?? 0);
    const asistieron = Number(r.asistieron ?? 0);
    return {
      source: 'CALENDARIO',
      eventoId: r.eventoId,
      eventoCompartidoId: r.eventoCompartidoId ?? null,
      fechaEvento: fechaEvt.toISOString(),
      horaInicio: r.horaInicio,
      tipo: r.tipo,
      nivel: r.nivel,
      step: r.step,
      tituloEvento: r.tituloEvento,
      horas: horasDeEvento(r.tipo, r.horarioEvento, r.duracionMin),
      duracionMin: eventDurationMin(r.tipo, r.horarioEvento, r.duracionMin),
      observacionesEvento: r.observacionesEvento,
      timeout: r.timeout,
      notasadvisor: r.notasadvisor,
      sesionCerrada,
      fechaCierreSesion: r.fechaCierreSesion ? new Date(r.fechaCierreSesion).toISOString() : null,
      inscritos,
      asistieron,
      absent: Math.max(0, inscritos - asistieron),
      estado: 'Conducted',
      canEdit,
      editReason,
    };
  });

  const logRows = await AdvisorEventLogRepository.findByAdvisorInRange(advisorId, fromISO, toISO);
  const historicos: HistoricoRow[] = logRows.map((r: AdvisorEventLogRow) => ({
    source: 'LOG',
    logId: r._id,
    eventoId: r.eventoId,
    fechaEvento: new Date(r.fechaEvento).toISOString(),
    horaInicio: r.horaInicio,
    tipo: r.tipo,
    nivel: r.nivel,
    step: r.step,
    tituloEvento: r.tituloEvento,
    timeout: r.horaFin,
    notasadvisor: r.observaciones,
    estado: r.estado,
    canceladoPor: r.canceladoPor,
    fechaTransicion: new Date(r.fechaTransicion).toISOString(),
    motivoTransicion: r.motivoTransicion,
  }));

  return { advisorId, year, month, vigentes, historicos };
}

/**
 * Edita timeout y/o notasadvisor de un evento vigente.
 * Solo el advisor asignado (matcheado por email) puede llamar.
 *
 * Valida:
 *   - Evento existe y advisor lo tiene asignado
 *   - Formato timeout HH:MM militar
 *   - timeout > horaInicio
 *   - Ventana temporal (NOW >= fechaEvento + 30 min)
 *   - sesionCerrada == false
 */
export async function updateAdvisorNotes(
  eventoId: string,
  sessionEmail: string,
  patch: {
    timeout?: string | null;
    notasadvisor?: string | null;
    tz?: string;
    /** Rol de la sesión NextAuth — viene SIEMPRE del route handler, no del body. */
    sessionRole?: string;
    /** Motivo obligatorio cuando un admin edita una sesión ya cerrada. */
    motivoAdminEdit?: string;
  },
): Promise<{ ok: true; timeout: string | null; notasadvisor: string | null; audited: boolean }> {
  // El rol determina si bypassea ventanas — calculamos `isCoordinator` con
  // el helper más abajo. Antes resolvemos el advisorId por email para validar
  // ownership cuando NO es coordinador.
  const advisorId = await resolveAdvisorIdByEmail(sessionEmail);

  const roleUpper = String(patch.sessionRole || '').toUpperCase();
  const isCoordinatorRole = ['COORDINADOR_ACADEMICO', 'SUPER_ADMIN', 'ADMIN'].includes(roleUpper);

  // Coordinador no necesita estar en ADVISORS (puede editar evento de cualquiera).
  // Advisor propio sí: si no está, no puede actuar.
  if (!isCoordinatorRole && !advisorId) {
    throw new ForbiddenError('Tu email no está registrado en ADVISORS');
  }

  // CALENDARIO.dia (timestamptz) es la única fuente de verdad para la hora.
  // CALENDARIO.hora (texto) es legacy — en datos históricos quedó guardado
  // como hora UTC en lugar de hora local, por eso NO se usa para validar.
  const tz = patch.tz && TZ_REGEX.test(patch.tz) ? patch.tz : 'America/Bogota';

  const evt = await queryOne<{
    advisor: string;
    dia: Date;
    sesionCerrada: boolean | null;
    horaInicioLocal: string | null;
    timeout: string | null;
    notasadvisor: string | null;
  }>(
    `SELECT "advisor", "dia", "sesionCerrada", "timeout", "notasadvisor",
            TO_CHAR("dia" AT TIME ZONE $2, 'HH24:MI') AS "horaInicioLocal"
     FROM "CALENDARIO" WHERE "_id" = $1`,
    [eventoId, tz],
  );
  if (!evt) throw new NotFoundError('Evento', eventoId);

  const sesionCerrada = evt.sesionCerrada === true;

  // Usamos el helper unificado para que la ventana sea la misma que ve el
  // cliente. Coordinador (COORDINADOR_ACADEMICO / SUPER_ADMIN / ADMIN) bypassea
  // ownership + ventana + sesionCerrada. Advisor propio sigue las reglas:
  //   - Es dueño del evento
  //   - No está cerrada
  //   - Está dentro de la ventana de registro, o Coordinación le autorizó esta
  //     sesión ya vencida (la propiedad del evento se exige igual, más abajo).
  const ws = await ventanaConAutorizacion(eventoId, new Date(evt.dia), patch.sessionRole);

  if (ws.isCoordinator) {
    // Si la sesión ya está cerrada y un coordinador la edita, exigir motivo
    // (queda registro de auditoría).
    if (sesionCerrada && !patch.motivoAdminEdit?.trim()) {
      throw new ValidationError('La sesión está cerrada — debes incluir un motivo obligatorio para editar.');
    }
  } else {
    if (evt.advisor !== advisorId) {
      throw new ForbiddenError('Este evento está asignado a otro advisor');
    }
    if (sesionCerrada) {
      throw new ValidationError('La sesión ya fue registrada (cerrada). No se puede editar.');
    }
    if (!ws.canRegister) {
      if (ws.isExpired) {
        throw new ValidationError(
          'Período de registro vencido. Para marcar asistencia y registrar la sesión, contacta al Coordinador Académico.',
        );
      }
      if (ws.minutesUntilRegister !== null) {
        throw new ValidationError(
          `Disponible 20 min después del inicio del evento (faltan ${ws.minutesUntilRegister} min).`,
        );
      }
      throw new ValidationError('No se puede registrar esta sesión en este momento.');
    }
  }

  const updates: string[] = [];
  const params: any[] = [];
  let i = 1;

  if (patch.timeout !== undefined) {
    if (patch.timeout !== null && patch.timeout !== '') {
      if (!TIMEOUT_REGEX.test(patch.timeout)) {
        throw new ValidationError('timeout debe estar en formato HH:MM militar (ej. 09:30, 14:00)');
      }
      if (evt.horaInicioLocal && patch.timeout <= evt.horaInicioLocal) {
        throw new ValidationError(`timeout (${patch.timeout}) debe ser mayor a la hora de inicio (${evt.horaInicioLocal})`);
      }
    }
    updates.push(`"timeout" = $${i++}`);
    params.push(patch.timeout || null);
  }

  if (patch.notasadvisor !== undefined) {
    updates.push(`"notasadvisor" = $${i++}`);
    params.push(patch.notasadvisor || null);
  }

  if (updates.length === 0) {
    throw new ValidationError('Sin campos para actualizar');
  }

  params.push(eventoId);
  const result = await queryOne<{ timeout: string | null; notasadvisor: string | null }>(
    `UPDATE "CALENDARIO" SET ${updates.join(', ')}, "_updatedDate" = NOW()
     WHERE "_id" = $${i}
     RETURNING "timeout", "notasadvisor"`,
    params,
  );

  // Auditoría: solo cuando el editor NO es el advisor propio del evento.
  // Las ediciones del propio advisor en su evento abierto son flujo normal
  // y no se registran (ruido). Las del coordinador/admin SÍ se registran
  // siempre que edite a otro advisor o una sesión ya cerrada.
  const shouldAudit = isCoordinatorRole && (evt.advisor !== advisorId || sesionCerrada);
  if (shouldAudit) {
    await AdvisorNotesAuditRepository.insert({
      eventoId,
      advisorIdAtEdit: evt.advisor,
      actorEmail: sessionEmail,
      actorRole: patch.sessionRole || 'unknown',
      motivo: patch.motivoAdminEdit?.trim() || '(sin motivo)',
      timeoutBefore: evt.timeout,
      timeoutAfter: result?.timeout ?? null,
      notasBefore: evt.notasadvisor,
      notasAfter: result?.notasadvisor ?? null,
      sesionEstabaCerrada: sesionCerrada,
    }).catch(err => console.warn('[updateAdvisorNotes] audit insert failed:', err?.message));
  }

  return {
    ok: true,
    timeout: result?.timeout ?? null,
    notasadvisor: result?.notasadvisor ?? null,
    audited: shouldAudit,
  };
}

/**
 * Cierra la sesión (botón "Registrar Sesión").
 *
 * Marca sesionCerrada=true. Si notasadvisor está vacío, set "no hubo novedades".
 * Requiere timeout válido previamente guardado.
 *
 * Reglas extendidas (V2 — ventana de 120 min + sin asistentes):
 *   - ADVISOR: solo puede cerrar dentro de [+30..+120 min]. Pasado eso, expira.
 *   - COORDINADOR_ACADEMICO/SUPER_ADMIN/ADMIN: bypass de ventana (puede cerrar
 *     fuera del rango, p.ej. una sesión vencida que el advisor no registró).
 *
 *   - Si `sinAsistentes=true`: marca TODOS los bookings con `asistio=false`
 *     (registro explícito de no-asistencia, no NULL) y cierra la sesión con
 *     `motivoCierre='SIN_ASISTENTES'`. Defensa: verifica primero que ningún
 *     booking tenga asistencia ya marcada — si lo hay, rechaza (sería
 *     incoherente decir "sin asistentes" y tener marcado a alguien).
 *
 *   - `motivoCierre` se setea automáticamente:
 *       NORMAL              → ADVISOR cerrando dentro de ventana con asistentes
 *       SIN_ASISTENTES      → cualquiera cerrando con sinAsistentes=true
 *       GESTION_COORDINADOR → coordinador cerrando fuera de ventana (>+120min)
 */
export async function closeSession(
  eventoId: string,
  sessionEmail: string,
  opts: {
    /** Marca el cierre como "sin asistentes" — pone asistio=false en todos los bookings. */
    sinAsistentes?: boolean;
    /** Rol de la sesión NextAuth — viene del route handler, no del body. */
    sessionRole?: string;
  } = {},
): Promise<{
  ok: true;
  fechaCierreSesion: string;
  notasadvisor: string;
  motivoCierre: MotivoCierre;
  bookingsActualizados: number;
}> {
  const roleUpper = String(opts.sessionRole || '').toUpperCase();
  const isCoordinatorRole = ['COORDINADOR_ACADEMICO', 'SUPER_ADMIN', 'ADMIN'].includes(roleUpper);

  const advisorId = await resolveAdvisorIdByEmail(sessionEmail);
  // Coordinador no necesita estar en ADVISORS.
  if (!isCoordinatorRole && !advisorId) {
    throw new ForbiddenError('Tu email no está registrado en ADVISORS');
  }

  const evt = await queryOne<{
    advisor: string;
    dia: Date;
    timeout: string | null;
    notasadvisor: string | null;
    sesionCerrada: boolean | null;
  }>(
    `SELECT "advisor", "dia", "timeout", "notasadvisor", "sesionCerrada"
     FROM "CALENDARIO" WHERE "_id" = $1`,
    [eventoId],
  );
  if (!evt) throw new NotFoundError('Evento', eventoId);
  if (evt.sesionCerrada === true) {
    throw new ValidationError('La sesión ya está cerrada');
  }
  if (!evt.timeout) {
    throw new ValidationError('Debes registrar la hora de fin (Time Out) antes de cerrar la sesión');
  }

  const ws = await ventanaConAutorizacion(eventoId, new Date(evt.dia), opts.sessionRole);

  if (!ws.isCoordinator) {
    if (evt.advisor !== advisorId) {
      throw new ForbiddenError('Este evento está asignado a otro advisor');
    }
    if (!ws.canRegister) {
      if (ws.isExpired) {
        throw new ValidationError(
          'Período de registro vencido. Para registrar la sesión, contacta al Coordinador Académico.',
        );
      }
      throw new ValidationError('La sesión no puede cerrarse aún');
    }
  }

  let bookingsActualizados = 0;
  if (opts.sinAsistentes === true) {
    // "Cerrar sin asistentes": desmarca a TODOS (asistencia, participación,
    // no aprobó y los criterios de la rúbrica). La falta justificada se conserva:
    // es un dato aparte y sigue siendo cierto que no asistieron.
    const upd = await query(
      `UPDATE "ACADEMICA_BOOKINGS"
         SET "asistio" = false, "asistencia" = false,
             "participacion" = false, "noAprobo" = false,
             "hePuntualidad" = false, "heAsignacion" = false,
             "daDominio" = false, "daDesafio" = false,
             "acPermanencia" = false, "acRespeto" = false,
             "acDisposicion" = false, "acMicrofono" = false,
             "rubricaEvaluada" = false,
             "_updatedDate" = NOW()
       WHERE (("eventoId" = $1) OR ("idEvento" = $1))
         AND ("cancelo" IS NULL OR "cancelo" = false)`,
      [eventoId],
    );
    bookingsActualizados = upd.rowCount ?? 0;
  } else {
    // Cierre normal: debe haber al menos un asistente marcado. Si hay inscritos
    // y nadie asistió, hay que marcar asistencia o cerrar "sin asistentes".
    const cnt = await queryOne<{ inscritos: number; asistieron: number }>(
      `SELECT COUNT(*)::int AS inscritos,
              COUNT(*) FILTER (WHERE "asistio" = true OR "asistencia" = true)::int AS asistieron
       FROM "ACADEMICA_BOOKINGS"
       WHERE (("eventoId" = $1) OR ("idEvento" = $1))
         AND ("cancelo" IS NULL OR "cancelo" = false)`,
      [eventoId],
    );
    if ((cnt?.inscritos ?? 0) > 0 && (cnt?.asistieron ?? 0) === 0) {
      throw new ValidationError(
        'No has marcado asistencia a ningún estudiante. Marca a los asistentes o activa "Cerrar sesión sin asistentes".',
      );
    }
  }

  // Determinar motivoCierre
  let motivoCierre: MotivoCierre = 'NORMAL';
  if (opts.sinAsistentes === true) {
    motivoCierre = 'SIN_ASISTENTES';
  } else if (ws.porAutorizacion) {
    // El guía cerrando fuera de plazo con la autorización de Coordinación.
    motivoCierre = 'AUTORIZADO';
  } else if (ws.isCoordinator && ws.isExpired) {
    // Esto sólo se evalúa para non-coordinator real (porque para coordinator
    // isExpired es false). Lo dejamos como protección — si en el futuro se
    // pasa role distinto, queda consistente.
    motivoCierre = 'GESTION_COORDINADOR';
  } else if (roleUpper && isCoordinatorRole) {
    // Coordinador cerrando fuera de la ventana del advisor (después del tope de
    // registro, +24h). Mismo motivo.
    const minutesElapsed = (Date.now() - new Date(evt.dia).getTime()) / 60_000;
    if (minutesElapsed > REGISTER_CLOSE_MIN) motivoCierre = 'GESTION_COORDINADOR';
  }

  const notas = (evt.notasadvisor && evt.notasadvisor.trim().length > 0)
    ? evt.notasadvisor
    : 'no hubo novedades';

  const result = await queryOne<{ fechaCierreSesion: Date; notasadvisor: string }>(
    `UPDATE "CALENDARIO"
     SET "sesionCerrada" = true,
         "fechaCierreSesion" = NOW(),
         "notasadvisor" = $2,
         "motivoCierre" = $3,
         "_updatedDate" = NOW()
     WHERE "_id" = $1
     RETURNING "fechaCierreSesion", "notasadvisor"`,
    [eventoId, notas, motivoCierre],
  );

  // Constancia de que la autorización se usó — también si cerró "sin asistentes",
  // donde el motivo del cierre es ése y no `AUTORIZADO`.
  if (ws.porAutorizacion) await marcarAutorizacionUsada('SESION', eventoId, sessionEmail);

  return {
    ok: true,
    fechaCierreSesion: result!.fechaCierreSesion.toISOString(),
    notasadvisor: result!.notasadvisor,
    motivoCierre,
    bookingsActualizados,
  };
}

/**
 * Lee el flag global APP_CONFIG.sesion_requiere_registro.
 * Default 'true' si no existe.
 */
export async function isRegistroSesionRequerido(): Promise<boolean> {
  const row = await queryOne<{ value: string }>(
    `SELECT "value" FROM "APP_CONFIG" WHERE "key" = 'sesion_requiere_registro'`,
  );
  return (row?.value ?? 'true').toLowerCase() === 'true';
}
