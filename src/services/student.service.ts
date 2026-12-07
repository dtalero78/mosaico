/**
 * Student Service
 *
 * Business logic for student profiles, academic history, step changes,
 * and status management.
 */

import 'server-only';
import { AcademicaRepository } from '@/repositories/academica.repository';
import { PeopleRepository } from '@/repositories/people.repository';
import { BookingRepository } from '@/repositories/booking.repository';
import { NotFoundError, ValidationError } from '@/lib/errors';
import { query, queryOne, queryMany } from '@/lib/postgres';
import { finSemanaSiguienteUTC } from '@/lib/semana';
import { liberarCupoBeneficiario, type TipoSalidaCupo } from '@/services/cupo-liberacion.service';
import { isContractExpired } from '@/lib/contract-expiry';
import { extractStepNumber as extractStepNum, isJumpStep, isExitosa, aproboElJump, getClassType, esTrainingClub } from '@/lib/motor-academico';
import { esFichaDeSql } from '@/lib/ficha-academica';

// Ensure ACADEMICA.fechaPromocionEspecial column exists (idempotent, once per server start).
// Written when student is promoted from F3 Step 45 to MASTER/IELS/B2FIRST/TOEFL;
// IELS/B2FIRST/TOEFL use it to compute the 100-day auto-promotion to DONE.
let fechaPromoEnsured = false;
async function ensureFechaPromocionEspecial() {
  if (fechaPromoEnsured) return;
  try {
    await query(`ALTER TABLE "ACADEMICA" ADD COLUMN IF NOT EXISTS "fechaPromocionEspecial" TIMESTAMPTZ`, []);
    fechaPromoEnsured = true;
  } catch (err: any) {
    console.warn('[student.service] ensureFechaPromocionEspecial:', err.message);
  }
}

/**
 * Get student profile.
 * Prioritizes ACADEMICA (beneficiaries), falls back to PEOPLE (titulares).
 * Also looks up login password from USUARIOS_ROLES by email.
 */
export async function getProfile(id: string) {
  // Try ACADEMICA first (has JOIN with PEOPLE for full profile)
  const profile = await AcademicaRepository.findProfileById(id);
  if (profile) {
    profile.existeEnAcademica = true;
    return enrichWithLoginPassword(profile);
  }

  // Fallback to PEOPLE (for titulares without academic record)
  const person = await PeopleRepository.findByIdOrNumeroId(id);
  if (!person) throw new NotFoundError('Student', id);
  person.existeEnAcademica = false;
  return enrichWithLoginPassword(person);
}

/**
 * Look up USUARIOS_ROLES.password by email and attach as claveLogin.
 */
async function enrichWithLoginPassword(profile: any) {
  if (!profile?.email) return profile;
  try {
    const user = await queryOne(
      `SELECT "password" FROM "USUARIOS_ROLES" WHERE "email" = $1`,
      [profile.email]
    );
    if (user?.password) {
      const isBcrypt = user.password.startsWith('$2a$') || user.password.startsWith('$2b$') || user.password.startsWith('$2y$');
      profile.claveLogin = isBcrypt ? '(Encriptada)' : user.password;
    }
  } catch (e) {
    // Non-critical — don't fail the profile
  }
  return profile;
}

/**
 * MOSAICO — Promueve un beneficiario desde el curso puente WELCOME a su curso REAL,
 * copiando campaign / curso / salón / nivel(módulo) / step(lección) desde PEOPLE a
 * ACADEMICA. Se dispara al asistir a la bienvenida o con el botón "Aprobar Welcome".
 * Idempotente: si PEOPLE no tiene curso real, no rompe. Registra en cambioStepHistory.
 * @param academicId  ACADEMICA._id
 */
/**
 * Primer módulo/lección de un curso (NIVELES por `curso`, ORDER BY orden). Se usa como
 * fallback cuando PEOPLE no tiene nivel/step (contratos previos al relleno) para que la
 * promoción aterrice al inicio del curso real.
 */
async function resolveFirstModuloLeccion(curso: string | null): Promise<{ nivel: string; step: string }> {
  if (!curso) return { nivel: '', step: '' };
  const row = await queryOne<{ code: string; step: string }>(
    `SELECT "code", "step" FROM "NIVELES" WHERE "curso" = $1
     ORDER BY "orden" ASC NULLS LAST, "code", "step" LIMIT 1`,
    [curso]
  );
  return { nivel: row?.code || '', step: row?.step || '' };
}

/**
 * Preview (solo lectura) del curso REAL al que se promovería al beneficiario desde
 * el curso puente WELCOME. No muta nada — alimenta el modal de confirmación.
 */
export async function previewPromoteFromWelcome(academicId: string) {
  const academic = await queryOne<any>(
    `SELECT "_id", "peopleId", "numeroId", "primerNombre", "segundoNombre", "primerApellido",
            "segundoApellido", "curso", "nivel", "step", "salon" FROM "ACADEMICA" WHERE "_id" = $1`,
    [academicId]
  );
  if (!academic) throw new NotFoundError('Registro académico', academicId);

  let people = academic.peopleId
    ? await queryOne<any>(`SELECT "campaign", "tipoCurso", "salon", "nivel", "step" FROM "PEOPLE" WHERE "_id" = $1`, [academic.peopleId])
    : null;
  if (!people) {
    people = await queryOne<any>(
      `SELECT "campaign", "tipoCurso", "salon", "nivel", "step" FROM "PEOPLE"
       WHERE "numeroId" = $1 AND "tipoUsuario" = 'BENEFICIARIO'
       ORDER BY "_createdDate" DESC NULLS LAST LIMIT 1`,
      [academic.numeroId]
    );
  }
  if (!people) throw new NotFoundError('PEOPLE del beneficiario', academicId);

  const nombre = [academic.primerNombre, academic.segundoNombre, academic.primerApellido, academic.segundoApellido]
    .filter(Boolean).join(' ').trim();

  // Fallback: si PEOPLE no trae nivel/step, usar el primer módulo/lección del curso real.
  let destNivel = people.nivel || '';
  let destStep = people.step || '';
  if (!destNivel || !destStep) {
    const first = await resolveFirstModuloLeccion(people.tipoCurso);
    destNivel = destNivel || first.nivel;
    destStep = destStep || first.step;
  }

  return {
    nombre,
    numeroId: academic.numeroId || null,
    actual: { curso: academic.curso || null, nivel: academic.nivel || null, step: academic.step || null, salon: academic.salon || null },
    destino: { campaign: people.campaign || null, curso: people.tipoCurso || null, salon: people.salon || null, nivel: destNivel || null, step: destStep || null },
  };
}

export interface PromoteWelcomeOpts {
  /**
   * Deja al alumno en la lección por la que VA su salón, no en la primera del
   * curso. Lo usa la aprobación de contratos migrados: entran a un salón que ya
   * lleva meses dictando, y con la Lección 00 quedarían desfasados del grupo.
   */
  leccionDelSalon?: boolean;
  /** Sólo agenda las clases que aún no ocurren (ver `approval.service`). */
  soloFuturos?: boolean;
}

export async function promoteFromWelcome(
  academicId: string,
  actor?: { email?: string; nombre?: string },
  opts: PromoteWelcomeOpts = {}
) {
  const academic = await queryOne<any>(
    `SELECT "_id", "peopleId", "numeroId", "userLogin", "curso", "nivel", "step", "cambioStepHistory" FROM "ACADEMICA" WHERE "_id" = $1`,
    [academicId]
  );
  if (!academic) throw new NotFoundError('Registro académico', academicId);

  // Sólo se promueve a quien ESTÁ en el curso puente WELCOME. Sin esta guarda,
  // ejecutarlo sobre un alumno ya promovido le copiaba encima el módulo/lección de
  // PEOPLE —normalmente Modulo 00 / Leccion 00— y le BORRABA el avance del curso.
  if (String(academic.curso || '').trim().toUpperCase() !== 'WELCOME') {
    throw new ValidationError(
      `Sólo se puede promover a un alumno que esté en el curso WELCOME. Éste ya está en "${academic.curso || '(sin curso)'}".`
    );
  }

  // PEOPLE del beneficiario: por peopleId; fallback por numeroId (BENEFICIARIO).
  // `fechaOnHold` y `finalContrato` se traen para decidir si el alumno queda
  // operativo al promoverlo (ver más abajo).
  const PEOPLE_COLS = `"_id", "campaign", "tipoCurso", "horarioCurso", "salon", "nivel", "step", "primerNombre", "primerApellido", "celular", "plataforma", "fechaOnHold", "finalContrato"`;
  let people = academic.peopleId
    ? await queryOne<any>(`SELECT ${PEOPLE_COLS} FROM "PEOPLE" WHERE "_id" = $1`, [academic.peopleId])
    : null;
  if (!people) {
    people = await queryOne<any>(
      `SELECT ${PEOPLE_COLS} FROM "PEOPLE"
       WHERE "numeroId" = $1 AND "tipoUsuario" = 'BENEFICIARIO'
       ORDER BY "_createdDate" DESC NULLS LAST LIMIT 1`,
      [academic.numeroId]
    );
  }
  if (!people) throw new NotFoundError('PEOPLE del beneficiario', academicId);

  // Fallback: si PEOPLE no trae nivel/step, aterrizar en el primer módulo/lección del curso real.
  let destNivel = people.nivel || '';
  let destStep = people.step || '';
  let leccionDelSalon = false;
  if (opts.leccionDelSalon && people.campaign && people.tipoCurso && people.horarioCurso) {
    // La misma regla que Cambio Académico: la lección del próximo evento del
    // salón (o la última, si el curso ya terminó).
    const { resolverCursoId, leccionActualCurso } = await import('@/services/cambio-academico.service');
    const cursoId = await resolverCursoId(people.campaign, people.tipoCurso, people.horarioCurso, people.salon);
    if (cursoId) {
      const l = await leccionActualCurso(cursoId, people.tipoCurso);
      if (l.modulo && l.leccion) {
        destNivel = l.modulo;
        destStep = l.leccion;
        leccionDelSalon = true;
      }
    }
  }
  if (!destNivel || !destStep) {
    const first = await resolveFirstModuloLeccion(people.tipoCurso);
    destNivel = destNivel || first.nivel;
    destStep = destStep || first.step;
  }
  // PEOPLE guarda el mismo módulo/lección del alumno: si se tomó la del salón,
  // se alinea para que la ficha y el panel no digan dos cosas distintas.
  if (leccionDelSalon && people._id) {
    await query(
      `UPDATE "PEOPLE" SET "nivel" = $2, "step" = $3, "_updatedDate" = NOW() WHERE "_id" = $1`,
      [people._id, destNivel, destStep]
    );
  }

  const before = `${academic.curso || '—'} / ${academic.nivel || '—'} / ${academic.step || '—'}`;
  const after = `${people.tipoCurso || '—'} / ${destNivel || '—'} / ${destStep || '—'}`;

  const entry = {
    fecha: new Date().toISOString(),
    accion: 'PROMOCION_WELCOME',
    de: before,
    a: after,
    realizadoPor: actor?.nombre || actor?.email || 'Sistema',
  };
  const history = Array.isArray(academic.cambioStepHistory) ? academic.cambioStepHistory : [];

  await query(
    `UPDATE "ACADEMICA"
       SET "campaign" = $2, "curso" = $3, "salon" = $4, "nivel" = $5, "step" = $6,
           "cambioStepHistory" = $7::jsonb, "_updatedDate" = NOW()
     WHERE "_id" = $1`,
    [
      academicId,
      people.campaign || null,
      people.tipoCurso || null,
      people.salon || null,
      destNivel,
      destStep,
      JSON.stringify([...history, entry]),
    ]
  );

  // ACTIVAR al alumno: promover desde WELCOME significa que ya está listo para
  // operar, así que queda habilitado en el momento y no espera al cron
  // `activate-academica` (que sólo actúa ≤10 días antes de `inicioCurso` y NUNCA
  // toma a quien tenga ese campo en NULL — así quedaban alumnos promovidos sin
  // poder entrar, incluso con el curso ya empezado).
  //
  // Se respetan las DOS causas legítimas de bloqueo: un alumno en OnHold o con el
  // contrato vencido no debe reactivarse por promoverlo.
  let activado = false;
  const enOnHold = !!people.fechaOnHold;
  const contratoVencido = people.finalContrato ? isContractExpired(people.finalContrato) : false;
  if (!enOnHold && !contratoVencido) {
    try {
      await query(
        `UPDATE "ACADEMICA" SET "estadoInactivo" = false, "_updatedDate" = NOW() WHERE "_id" = $1`,
        [academicId]
      );
      // La cuenta se resuelve por IDENTIDAD (userLogin único → numberid), nunca por
      // email: los hermanos comparten el correo del apoderado.
      await query(
        `UPDATE "USUARIOS_ROLES" SET "activo" = true, "_updatedDate" = NOW()
          WHERE ($1 <> '' AND "userLogin" = $1)
             OR ($1 = '' AND UPPER(TRIM("numberid")) = UPPER(TRIM($2)) AND "rol" = 'ESTUDIANTE')`,
        [String(academic.userLogin || '').trim(), String(academic.numeroId || '').trim()]
      );
      activado = true;
    } catch (err: any) {
      console.warn(`[promoteFromWelcome] activación falló para ${academicId}:`, err?.message || err);
    }
  }

  // Generar los agendamientos del curso REAL (idempotente — sólo crea los que
  // falten). Cierra el hueco de que promover desde WELCOME —por auto-avance al
  // marcar asistencia (autoAdvanceStep) o por el botón "Aprobar Welcome"— dejaba
  // al alumno sin bookings. Best-effort: nunca debe romper la promoción.
  let bookingsCreados = 0;
  try {
    const { generarBookingsBeneficiario } = await import('@/services/cursos-campaign-eventos.service');
    bookingsCreados = await generarBookingsBeneficiario(academicId, {
      campaign: people.campaign,
      tipoCurso: people.tipoCurso,
      horarioCurso: people.horarioCurso,
      salon: people.salon,
      numeroId: academic.numeroId,
      primerNombre: people.primerNombre,
      primerApellido: people.primerApellido,
      celular: people.celular,
      plataforma: people.plataforma,
    }, { soloFuturos: opts.soloFuturos === true });
  } catch (err: any) {
    console.warn(`[promoteFromWelcome] generarBookings falló para ${academicId}:`, err?.message || err);
  }

  return { promoted: true, before, after, bookingsCreados, activado, enOnHold, contratoVencido, leccionDelSalon };
}

/**
 * Get academic history: academic record + class list.
 */
/**
 * Historial de clases del estudiante — vista ADMIN (`/student/[id]` › Académica).
 *
 * Muestra **todas las pasadas + la semana en curso + la semana siguiente**
 * (corte: `finSemanaSiguienteUTC`). El panel del ALUMNO usa un corte más
 * estrecho (sólo la semana en curso) y no pasa por aquí.
 *
 * Aun con esa ventana, un alumno recién aprobado cuyo curso arranque más
 * adelante puede quedar con la tabla vacía y leerse como "no se agendó" —
 * justo lo contrario de lo que se audita aquí. Por eso se devuelven siempre
 * `ocultasFuturas`/`primeraFutura` (para avisarlo) e `incluirFuturas` permite
 * ver el agendamiento completo.
 */
export async function getAcademicHistory(id: string, limit: number = 100, incluirFuturas = false) {
  // Try ACADEMICA by any ID field
  let academicRecord = await AcademicaRepository.findByAnyId(id);

  // Fallback: find person, then look up ACADEMICA by numeroId
  if (!academicRecord) {
    const person = await PeopleRepository.findByIdOrNumeroId(id);
    if (person?.numeroId) {
      academicRecord = await AcademicaRepository.findByNumeroId(person.numeroId);
    }
  }

  if (!academicRecord) throw new NotFoundError('Academic record', id);

  // Get class history using the student's _id
  const rawAll = await BookingRepository.findByStudentId(academicRecord._id, limit);
  // Historial: solo clases pasadas + de la semana corriente; se ocultan las de
  // semanas FUTURAS (fechaEvento < inicio de la próxima semana).
  const cutoff = await finSemanaSiguienteUTC();
  const esFutura = (c: any) => !!c.fechaEvento && new Date(c.fechaEvento).getTime() >= cutoff;
  const futuras = rawAll.filter(esFutura);
  const rawClasses = incluirFuturas ? rawAll : rawAll.filter((c: any) => !esFutura(c));
  // Se informan aunque se estén mostrando, para que la UI pueda decir "N de M son futuras".
  // Comparar por timestamp: `fechaEvento` llega como Date de pg y ordenarlas como
  // texto daría el orden alfabético del nombre del mes ("Apr 2027" < "Aug 2026").
  const primeraFuturaMs = futuras.reduce<number | null>((min, c: any) => {
    const t = new Date(c.fechaEvento).getTime();
    return Number.isFinite(t) && (min === null || t < min) ? t : min;
  }, null);
  const primeraFutura = primeraFuturaMs === null ? null : new Date(primeraFuturaMs).toISOString();

  // Target de la nivelación (las sesiones NIVELACION no traen sesionModulo/Leccion;
  // su módulo/lección reforzada vive en ACADEMICA.detalleNivelacion).
  let niv: any = null;
  try {
    const dn = await queryOne<{ detalleNivelacion: any }>(
      `SELECT "detalleNivelacion" FROM "ACADEMICA" WHERE "_id"=$1`, [academicRecord._id]
    );
    niv = dn?.detalleNivelacion;
    if (typeof niv === 'string') { try { niv = JSON.parse(niv); } catch { niv = null; } }
  } catch { niv = null; }
  const nivOk = niv && (niv.modulo || niv.leccion) ? niv : null;

  // Normalize: asistio is the source of truth (asistencia column has stale/inverted data from migration)
  const classes = rawClasses.map((c: any) => {
    const esNiv = c.tipo === 'NIVELACION';
    return {
      ...c,
      asistencia: c.asistio != null ? c.asistio : c.asistencia,
      sesionModulo: (esNiv && !c.sesionLeccion && nivOk?.modulo) ? nivOk.modulo : c.sesionModulo,
      sesionLeccion: (esNiv && !c.sesionLeccion && nivOk?.leccion) ? nivOk.leccion : c.sesionLeccion,
      esNivelacion: esNiv,
    };
  });

  return {
    academicRecord,
    classes,
    totalClasses: classes.length,
    ocultasFuturas: futuras.length,
    primeraFutura,
    incluyeFuturas: incluirFuturas,
  };
}

/**
 * Update student fields (whitelisted).
 */
const ALLOWED_UPDATE_FIELDS = [
  'primerNombre', 'segundoNombre', 'primerApellido', 'segundoApellido',
  'email', 'celular', 'telefono', 'fechaNacimiento', 'genero',
  'ciudad', 'domicilio', 'nivel', 'step', 'nivelParalelo', 'stepParalelo',
  'plataforma', 'plan', 'contrato', 'vigencia', 'finalContrato',
  'estadoInactivo', 'empresa', 'cargo', 'ingresos', 'medioPago',
  'asesor', 'agenteAsignado', 'asesorAsignado',
  'comentarios', 'comentariosAdministrativo', 'observacionesContrato',
  'tipoUsuario', 'estado', 'numeroId',
];

export async function updateStudent(id: string, body: Record<string, any>) {
  const student = await PeopleRepository.updateFields(id, body, ALLOWED_UPDATE_FIELDS);
  if (!student) throw new ValidationError('No valid fields to update');
  return student;
}

/**
 * Toggle student active/inactive status.
 *
 * Persists `suspenddata` (last suspension event) and increments
 * `suspendcount` (only on INACTIVACION). Requires `motivo` and the
 * authenticated user info (`realizadoPor`) so the suspension is
 * auditable. Both fields are mandatory at the API layer.
 *
 * Returns `statusChanged: false` if the requested state matches current.
 */
interface ToggleStatusOptions {
  motivo: string;
  realizadoPor: string;        // email of the admin executing the action
  realizadoPorNombre?: string; // optional display name
  /**
   * Cómo sale el alumno del salón. Sólo aplica al INACTIVAR y sólo a un
   * BENEFICIARIO: 'REEMPLAZO' le da su asiento a otro (no vuelve desde la ficha)
   * y 'TEMPORAL' deja abierta la puerta ("Activar" sigue, exigiendo un salón con
   * cupo). Las dos sueltan el asiento igual — lo que cambia es el regreso.
   */
  tipoSalida?: TipoSalidaCupo | null;
}

export async function toggleStatus(id: string, active: boolean, opts: ToggleStatusOptions) {
  const person = await PeopleRepository.findByIdOrThrow(id);

  const currentlyInactive = person.estadoInactivo === true;
  const wantInactive = !active;

  if (currentlyInactive === wantInactive) {
    return { student: person, statusChanged: false };
  }

  // Inactivar a un alumno es sacarlo del salón: se suelta su asiento, se borra su
  // curso y se sueltan sus clases futuras, y queda escrito de dónde salió. Va
  // ANTES del toggle a propósito: el toggle es idempotente (arriba corta si ya
  // está en ese estado), así que si esto fallara después, el reintento saldría por
  // el corte y el asiento quedaría tomado por alguien que ya no cursa.
  // Sobre un TITULAR no hace nada: el cupo es del alumno.
  let liberacion: { clasesSoltadas: number } | null = null;
  if (wantInactive) {
    liberacion = await liberarCupoBeneficiario(id, {
      origen: 'INACTIVACION',
      tipoSalida: opts.tipoSalida ?? null,
      motivo: opts.motivo,
      realizadoPor: opts.realizadoPor,
      realizadoPorNombre: opts.realizadoPorNombre ?? null,
    });
  }

  const suspendData = {
    accion: (wantInactive ? 'INACTIVACION' : 'REACTIVACION') as 'INACTIVACION' | 'REACTIVACION',
    tipoSalida: wantInactive ? (opts.tipoSalida ?? null) : null,
    motivo: opts.motivo,
    fecha: new Date().toISOString(),
    realizadoPor: opts.realizadoPor,
    realizadoPorNombre: opts.realizadoPorNombre,
  };

  // Persist toggle + suspenddata + (conditionally) increment suspendcount.
  // suspendcount only grows on INACTIVACION; REACTIVACION leaves it intact.
  const updated = await PeopleRepository.toggleStatusWithSuspendData(id, wantInactive, suspendData);

  // Sync estadoInactivo in ACADEMICA (match by numeroId)
  if (person.numeroId) {
    try {
      await query(
        `UPDATE "ACADEMICA" SET "estadoInactivo" = $1, "_updatedDate" = NOW()
          WHERE "numeroId" = $2 AND ${esFichaDeSql('$3', '$4')}`,
        [wantInactive, person.numeroId, person._id, person.contrato || '']
      );
    } catch (err) {
      console.warn('⚠️ Could not sync ACADEMICA.estadoInactivo for', person.numeroId, err);
    }
  }

  // Sync login access in USUARIOS_ROLES — por IDENTIDAD del alumno (Fase 2):
  // userLogin / numberid (= numeroId). NO por email: los hermanos comparten el
  // email del apoderado y el email del TITULAR puede matchear la cuenta de un hijo.
  if (person.numeroId || (person as any).userLogin) {
    try {
      await query(
        `UPDATE "USUARIOS_ROLES" SET "activo" = $1, "_updatedDate" = NOW()
         WHERE ($3 <> '' AND "userLogin" = $3)
            OR ($2 <> '' AND REPLACE(REPLACE(REPLACE("numberid",'.',''),'-',''),' ','')
                  = REPLACE(REPLACE(REPLACE($2,'.',''),'-',''),' ',''))`,
        [!wantInactive, person.numeroId || '', (person as any).userLogin || '']
      );
    } catch (err) {
      console.warn('⚠️ Could not sync USUARIOS_ROLES.activo for', person.numeroId, err);
    }
  }

  return {
    student: updated,
    statusChanged: true,
    previousStatus: currentlyInactive,
    newStatus: wantInactive,
    suspenddata: suspendData,
    clasesSoltadas: liberacion?.clasesSoltadas ?? 0,
    cupoLiberado: liberacion !== null,
  };
}

// --- Auto-advance helpers ---

async function isCurrentStepComplete(
  studentId: string,
  nivel: string,
  stepName: string,
  overrideStudentId: string
): Promise<boolean> {
  const stepNum = extractStepNum(stepName);
  if (stepNum === null) return false;

  // Manual overrides have absolute priority
  const { StepOverridesRepository } = await import('@/repositories/niveles.repository');
  const override = await StepOverridesRepository.findByStudentAndStep(overrideStudentId, stepName);
  if (override !== null) return override.isCompleted === true;

  const esJump = isJumpStep(stepName);

  const allNivelClasses = await queryMany(
    `SELECT b."tipo", b."nombreEvento", b."asistio", b."asistencia", b."participacion", b."noAprobo",
            COALESCE(c."step", b."step") AS "step"
     FROM "ACADEMICA_BOOKINGS" b
     LEFT JOIN "CALENDARIO" c ON (c."_id" = b."eventoId" OR c."_id" = b."idEvento")
     WHERE (b."idEstudiante" = $1 OR b."studentId" = $1)
       AND COALESCE(c."nivel", b."nivel") = $2
       AND (b."cancelo" IS NULL OR b."cancelo" = false)`,
    [studentId, nivel]
  );

  const clasesDelStep = allNivelClasses.filter(
    (c: any) => extractStepNum(c.step) === stepNum
  );

  if (esJump) {
    // Jump completed when ANY booking has: asistencia=true AND participacion=true
    // AND noAprobo!==true AND not cancelled. Previous failed attempts don't block
    // a later successful one.
    return clasesDelStep.some((c: any) => aproboElJump(c));
  }

  const tieneNoAprobo = clasesDelStep.some((c: any) => c.noAprobo === true);
  const sesionesExitosas = clasesDelStep.filter((c: any) => getClassType(c) === 'SESSION' && isExitosa(c)).length;
  // Only TRAINING clubs count toward step completion
  const trainingClubsExitosos = clasesDelStep.filter((c: any) => {
    if (getClassType(c) !== 'CLUB') return false;
    const name = c.step || c.nombreEvento || '';
    return esTrainingClub(name) && isExitosa(c);
  }).length;
  return sesionesExitosas >= 2 && trainingClubsExitosos >= 1 && !tieneNoAprobo;
}

/**
 * Auto-advance student to the next step if their current step is now complete.
 * Called after an advisor saves an evaluation.
 *
 * Rules:
 * - Only advances if the booking is for the student's CURRENT step (not a past step).
 * - Skips WELCOME and ESS levels.
 * - Respects STEP_OVERRIDES (manual overrides have absolute priority).
 * - Returns null if no advancement happened, or details of the new step.
 */
export async function autoAdvanceStep(bookingId: string) {
  const booking = await BookingRepository.findBookingById(bookingId);
  if (!booking) return null;

  const studentId = booking.studentId || booking.idEstudiante;
  // Normalize nivel: "BN1 - Step 5" (tituloONivel stored as nivel) → "BN1"
  const bookingNivel = (booking.nivel || '').split(' - ')[0].trim() || booking.nivel;
  const bookingStep = booking.step;

  if (!studentId || !bookingNivel || !bookingStep) return null;
  if (bookingNivel === 'ESS') return null;

  // Get student's current nivel/step
  let student: any = await AcademicaRepository.findByAnyId(studentId);
  if (!student) student = await PeopleRepository.findByIdOrNumeroId(studentId);
  if (!student) return null;

  // ─── MOSAICO: curso puente WELCOME → curso REAL (promoción al marcar asistencia) ───
  // El alumno nace en el curso puente WELCOME (ACADEMICA.curso='WELCOME'). Cuando el
  // Guía marca asistencia (en la sesión de bienvenida), se auto-promueve a su curso
  // real copiando campaign/curso/salón/módulo/lección desde PEOPLE→ACADEMICA (misma
  // lógica que el botón "Aprobar Welcome"). Idempotente: tras promover, curso deja de
  // ser 'WELCOME' y esta rama no vuelve a dispararse.
  if (student.curso === 'WELCOME') {
    if (!booking.asistio && !booking.asistencia) return null;
    console.log(`🎓 [AutoAdvance] WELCOME (curso puente) → curso real for ACADEMICA ${student._id}`);
    try {
      const res = await promoteFromWelcome(student._id, { nombre: 'Auto-promoción (asistencia WELCOME)' });
      return { advanced: true, welcome: true, ...res };
    } catch (err: any) {
      console.warn(`[AutoAdvance] promoteFromWelcome falló para ${student._id}:`, err?.message || err);
      return null;
    }
  }

  if (extractStepNum(bookingStep) === null) return null;

  // ─── SPECIAL NIVELES (MASTER, IELS, B2FIRST, TOEFL) ─────────────────────
  // Dispatch to dedicated service when student is in one of these end-of-program
  // niveles. Each promote* function has its own conditions; default returns null
  // so students stay in place until business rules are defined.
  const { isSpecialNivel, autoAdvanceSpecialNivel } = await import('@/services/special-nivel.service');
  if (isSpecialNivel(student.nivel)) {
    return autoAdvanceSpecialNivel(student, booking);
  }

  // Sólo avanzamos dentro del MISMO nivel — esta guarda nunca se relaja.
  if (student.nivel !== bookingNivel) return null;

  // Para steps NORMALES (1-4, 6-9, 11-14, etc.): el booking debe ser del MISMO
  // step del estudiante (por NÚMERO, no por string). El bookingStep puede venir
  // como "Step N" (SESSION) o "TRAINING - Step N" / "GRAMMAR - Step N" / etc.
  // (CLUB), y student.step siempre es "Step N" puro. Comparar por número resuelve
  // el desfase de prefijo: una TRAINING - Step N atendida por un estudiante que
  // está en Step N completa el step (si junto con sus 2 sesiones cumple la regla)
  // y debe disparar el avance — el bug anterior, `student.step !== bookingStep`
  // como strings, bloqueaba este caso y regeneraba "pegados" cada día (mayo 2026).
  //
  // Para JUMPS (5, 10, 15, 20, 25, 30, 35, 40, 45): se relaja la guarda incluso
  // por número, para destrabar estudiantes que aprobaron el Jump fuera de orden
  // (Opción B). La validación dura de aprobación sigue en aproboElJump() dentro
  // de isCurrentStepComplete() más abajo, así que un Jump no aprobado jamás
  // avanza aunque pase esta guarda.
  const esJumpDelBooking = isJumpStep(bookingStep);
  if (!esJumpDelBooking) {
    const sNum = extractStepNum(student.step);
    const bNum = extractStepNum(bookingStep);
    if (sNum === null || bNum === null || sNum !== bNum) return null;
  }

  // Resolve overrideStudentId (STEP_OVERRIDES uses PEOPLE _id)
  let overrideStudentId = student._id;
  if (student.numeroId) {
    const peopleRecord = await PeopleRepository.findByIdOrNumeroId(student.numeroId);
    if (peopleRecord) overrideStudentId = peopleRecord._id;
  }

  const isComplete = await isCurrentStepComplete(
    studentId,
    student.nivel,   // use student's actual nivel from ACADEMICA for class lookup
    bookingStep,
    overrideStudentId
  );
  if (!isComplete) return null;

  // ─── F3 Step 45 (Jump) approved → route to MASTER (DONE-of-program) ───
  // Motor LGS heredado: dormido en MOSAICO (no existe el nivel F3 ni los
  // Steps 46-49). Se conserva la lógica de graduación de fin de programa;
  // sin selección de prueba internacional el destino por defecto es MASTER.
  // fechaPromocionEspecial se guarda sólo para auditoría.
  //
  // Si finalContrato ya está vencido en este punto, se aplica la regla de
  // special-nivel.service post-promoción (MASTER → DONE Step 50 + bloqueo).
  if (extractStepNum(bookingStep) === 45 && student.nivel === 'F3') {
    const {
      resolveNivelacionGuiaTarget,
      autoAdvanceSpecialNivel,
    } = await import('@/services/special-nivel.service');
    const target = resolveNivelacionGuiaTarget(null);
    await ensureFechaPromocionEspecial();
    if (student._id) {
      await query(
        `UPDATE "ACADEMICA"
         SET "fechaPromocionEspecial" = NOW(), "_updatedDate" = NOW()
         WHERE "_id" = $1`,
        [student._id]
      ).catch(err => console.warn('[autoAdvanceStep] fechaPromocionEspecial write failed:', err.message));
    }
    await changeStep(studentId, target.step);

    // Post-promotion: if the contract is already expired, apply the
    // special-nivel rule immediately so the student is left in the right
    // final state (blocked, with or without a Step 50 jump).
    const studentForCheck = {
      _id:        student._id,
      numeroId:   student.numeroId,
      email:      (student as any).email,
      nivel:      target.nivel,
      step:       target.step,
      finalContrato: (student as any).finalContrato,
    };
    const blockResult = await autoAdvanceSpecialNivel(studentForCheck, null);
    if (blockResult?.graduated) {
      return {
        advanced: true,
        from: { nivel: 'F3', step: 'Step 45' },
        to:   blockResult.to ?? { nivel: target.nivel, step: target.step },
        message: blockResult.message,
      };
    }

    return {
      advanced: true,
      from: { nivel: 'F3', step: 'Step 45' },
      to:   { nivel: target.nivel, step: target.step },
    };
  }

  // Use getEffectiveStepNumber to find the real target step.
  // Handles cascading: if Steps 1-4 are all complete, advances directly to Step 5 (Jump).
  // If all nivel steps are complete (returns 0), falls back to next sequential step (level transition).
  const { getEffectiveStepNumber } = await import('@/services/student-booking.service');
  const effectiveStepNum = await getEffectiveStepNumber(studentId, student.nivel);

  // Anti-retroceso: si el cálculo arroja un step MENOR que el actual del
  // estudiante, significa que faltan bookings (típico tras Clear Historic).
  // En ese caso NO retroceder — preservar student.step y abortar el avance.
  const currentStepNumForGuard = extractStepNum(student.step) ?? 0;
  if (effectiveStepNum > 0 && effectiveStepNum < currentStepNumForGuard) return null;

  const targetStepName = effectiveStepNum > 0
    ? `Step ${effectiveStepNum}`
    : `Step ${extractStepNum(bookingStep)! + 1}`; // all nivel steps done → advance to next level

  const { NivelesRepository } = await import('@/repositories/niveles.repository');
  const nextNivelInfo = await NivelesRepository.findByStepName(targetStepName);
  if (!nextNivelInfo) {
    // No next step — student has completed the entire program (e.g., Step 45).
    // Block platform access by removing their login credentials from USUARIOS_ROLES.
    // Fase 2: por IDENTIDAD (userLogin / numberid). NO por email: los hermanos
    // comparten el email del apoderado y borraría la cuenta equivocada.
    if (student.numeroId || (student as any).userLogin) {
      await query(
        `DELETE FROM "USUARIOS_ROLES"
          WHERE ($2 <> '' AND "userLogin" = $2)
             OR ($1 <> '' AND REPLACE(REPLACE(REPLACE("numberid",'.',''),'-',''),' ','')
                   = REPLACE(REPLACE(REPLACE($1,'.',''),'-',''),' ',''))`,
        [student.numeroId || '', (student as any).userLogin || '']
      );
    }
    return {
      advanced: false,
      graduated: true,
      from: { nivel: bookingNivel, step: bookingStep },
      message: 'Programa completado. Acceso a la plataforma bloqueado.',
    };
  }

  await changeStep(studentId, targetStepName);

  return {
    advanced: true,
    from: { nivel: bookingNivel, step: bookingStep },
    to: { nivel: nextNivelInfo.code, step: targetStepName },
  };
}

/**
 * Change student step (regular or parallel level).
 * Updates both PEOPLE and ACADEMICA tables.
 */
export async function changeStep(
  id: string,
  newStep: string
) {
  // Try ACADEMICA first (the /student/[id] page uses ACADEMICA _id)
  const academic = await AcademicaRepository.findByAnyId(id);

  // Resolve PEOPLE record — only BENEFICIARIO should be updated.
  // Priority: academic.usuarioId (direct _id link) → findBeneficiarioByNumeroId → fallback
  let person: any = null;
  if (academic) {
    if (academic.usuarioId) {
      const candidate = await PeopleRepository.findById(academic.usuarioId);
      if (candidate && (candidate as any).tipoUsuario === 'BENEFICIARIO') {
        person = candidate;
      }
    }
    if (!person && academic.numeroId) {
      person = await PeopleRepository.findBeneficiarioByNumeroId(academic.numeroId);
    }
  } else {
    // No ACADEMICA record — fall back to direct PEOPLE lookup
    person = await PeopleRepository.findByIdOrNumeroId(id);
  }

  const numeroId = academic?.numeroId || (person as any)?.numeroId;
  if (!academic && !person) throw new NotFoundError('Student', id);

  // Look up the nivel info for this step
  const { NivelesRepository } = await import('@/repositories/niveles.repository');
  const nivelInfo = await NivelesRepository.findByStepName(newStep);
  if (!nivelInfo) throw new NotFoundError('Step', newStep);

  const isParallel = nivelInfo.esParalelo === true;
  const nivel = nivelInfo.code;

  // Update ACADEMICA
  if (numeroId) {
    await AcademicaRepository.updateStep(numeroId, nivel, newStep, isParallel, academic?._id || null);
  }

  // Update PEOPLE
  let updatedPerson = person;
  if (person) {
    updatedPerson = await PeopleRepository.updateStep(person._id, nivel, newStep, isParallel);
  }

  const fieldNames = isParallel
    ? { nivelParalelo: nivel, stepParalelo: newStep }
    : { nivel, step: newStep };

  // ─── Block user when target is Step 50 (DONE) ───
  // Catches both auto-promotion to DONE AND manual admin promotion via "Cambiar Step".
  // Ensures consistent inactivation in ACADEMICA + PEOPLE + USUARIOS_ROLES.
  if (newStep === 'Step 50' && nivel === 'DONE') {
    const studentForBlock = {
      _id: academic?._id ?? (person as any)?._id,
      numeroId: numeroId,
      email: (academic as any)?.email ?? (person as any)?.email,
      nivel,
      step: newStep,
    };
    const { promoteToDoneAndBlock } = await import('@/services/special-nivel.service');
    await promoteToDoneAndBlock(studentForBlock, 'manual promotion to Step 50').catch(err =>
      console.warn('[changeStep] promoteToDoneAndBlock failed:', err.message)
    );
  }

  return {
    student: updatedPerson || academic,
    isParallel,
    updatedFields: fieldNames,
  };
}
