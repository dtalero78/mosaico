import 'server-only';
import { matriculaAbierta, corteMatricula, addMonths, hoyEnChile, TZ_OPERACION } from '@/lib/cursos-campaign';
import { randomUUID } from 'crypto';
import { query, transaction } from '@/lib/postgres';
import { ValidationError } from '@/lib/errors';
import { ids } from '@/lib/id-generator';
import { generateUserLogin } from '@/lib/user-login';
import { syncFinancieroSaldo } from '@/services/pagos-titulares.service';
import { resolverLiderComercial, resolverEscalera, type LiderComercial } from '@/lib/crm';
import { welcomeModuloForCurso } from '@/lib/welcome-modulo';
import { apoderadoPorDefectoEsTitular, resolverApoderado } from '@/lib/apoderado';
import { RESERVA_CUPO_MIN } from '@/lib/cupo';
import { asegurarCupoSalon } from '@/services/cupo-guard.service';
import { resolverCurso } from '@/services/curso-resolver.service';
import { normalizarSalon } from '@/lib/curso-salon';
import { MENSAJE_SIN_CUPO } from '@/lib/cursos-campaign';
import { normalizeNumeroId } from '@/lib/numeroid-normalize';
import { normalizeTelefonoOrNull } from '@/lib/telefono-normalize';
import { assertPuedeInscribirBeneficiario } from '@/services/inscripcion-beneficiario.service';
import { esFichaDeSql, fichaDePersonaSql, ORDEN_FICHA, ordenFichaSql, ordenPersonaDeFichaSql } from '@/lib/ficha-academica';

/**
 * Regla numeroId MOSAICO:
 *  - Un **beneficiario** (alumno) sólo puede estar INSCRITO en UN contrato, así que
 *    no puede repetirse en el formulario ni tener otra inscripción viva.
 *  - El **titular** SÍ puede tener varios contratos (mismo numeroId). Eso NO se rechaza
 *    aquí; la ruta lo detecta con `buscarTitularExistente` y pide confirmación (modal).
 *
 * ⚠ Antes bastaba con que el numeroId EXISTIERA en PEOPLE para rechazar, sin mirar
 * si era una inscripción o sólo una titularidad: eso bloqueaba a todo titular que
 * quisiera cursar, aunque el mensaje de error ya decía la regla correcta. Ahora la
 * decisión la toma `assertPuedeInscribirBeneficiario`, la misma que usa el alta de
 * beneficiario sobre un contrato existente.
 *
 * Compartida por Crear Contrato y Migrar Contrato.
 */
export async function validarNumeroIds(titular: any, beneficiarios: any[]) {
  // Se comparan NORMALIZADOS: "8.986.549-2" y "89865492" son la misma persona,
  // y sin esto el duplicado del formulario se colaría por la diferencia de puntos.
  const incomingIds: string[] = [titular?.numeroId, ...((beneficiarios || []).map((b: any) => b?.numeroId))]
    .map((x: any) => normalizeNumeroId(x))
    .filter((x: string) => x !== '');
  const dupEnFormulario = incomingIds.find((id, i) => incomingIds.indexOf(id) !== i);
  if (dupEnFormulario) {
    throw new ValidationError(`numeroId duplicado en el formulario: ${dupEnFormulario}. Solo el titular puede ser su propio beneficiario (marque "¿Este titular será beneficiario?").`);
  }
  // Cada beneficiario del formulario pasa por la regla de inscripción. El número
  // de contrato aún no existe (se genera después de validar), así que va en null:
  // ninguna fila previa puede ser "de este mismo contrato".
  const benefIds: string[] = ((beneficiarios || []).map((b: any) => b?.numeroId))
    .map((x: any) => normalizeNumeroId(x))
    .filter((x: string) => x !== '');
  for (const benefId of benefIds) {
    await assertPuedeInscribirBeneficiario(benefId, null);
  }
}

/**
 * Devuelve los contratos donde el `numeroId` ya figura como TITULAR (o cualquier
 * registro, priorizando TITULAR), o null si no existe. Lo usan Crear/Migrar Contrato
 * para advertir "ya existe un contrato con este ID" antes de crear otro.
 */
export async function buscarTitularExistente(numeroId: string): Promise<{ numeroId: string; nombre: string; contratos: string[] } | null> {
  const id = String(numeroId || '').trim();
  if (!id) return null;
  const r = await query(
    `SELECT "primerNombre","primerApellido","contrato"
       FROM "PEOPLE" WHERE "numeroId" = $1
      ORDER BY ("tipoUsuario" = 'TITULAR') DESC, "_createdDate" DESC`,
    [id]
  );
  if (!r.rows.length) return null;
  const nombre = `${r.rows[0].primerNombre || ''} ${r.rows[0].primerApellido || ''}`.trim();
  const contratos = Array.from(new Set(r.rows.map((x: any) => x.contrato).filter(Boolean)));
  return { numeroId: id, nombre, contratos: contratos as string[] };
}

/**
 * Servicio compartido de creación de contrato MOSAICO.
 *
 * Contiene TODA la lógica de creación (PEOPLE titular + beneficiarios, ACADEMICA
 * en el curso puente WELCOME inactiva, USUARIOS_ROLES con login bloqueado, cupos
 * en CURSOS_CAMPAIGN, FINANCIEROS y PAGOS_TITULARES cuota#0). Lo usan:
 *   - Crear Contrato  (POST /api/postgres/contracts)  → N° auto-generado.
 *   - Migrar Contrato (POST /api/admin/migrar-contrato) → N° digitado manualmente.
 *
 * La ÚNICA diferencia entre ambos flujos es de dónde viene `contrato`. Todo lo
 * demás (estado inicial Pendiente/inactivo, ACADEMICA WELCOME, login bloqueado)
 * es idéntico — mantener esto en un solo lugar evita que las rutas diverjan.
 */

export const VALID_TIPO_PLAN = ['Contado', 'Credito', 'Colaborador'] as const;
export type TipoPlan = typeof VALID_TIPO_PLAN[number];

export function normalizeTipoPlan(v: any): TipoPlan | null {
  if (!v) return null;
  const s = String(v).trim();
  return (VALID_TIPO_PLAN as readonly string[]).includes(s) ? (s as TipoPlan) : null;
}

/** Parse string monetario "$ 1.234.567" / "1234567" / "1234.5" → number. */
export function parseMoney(v: any): number {
  if (v === null || v === undefined || v === '') return 0;
  if (typeof v === 'number') return v;
  const cleaned = String(v).replace(/\./g, '').replace(',', '.').replace(/[^0-9.\-]/g, '');
  const n = parseFloat(cleaned);
  return Number.isFinite(n) ? n : 0;
}

export interface BeneficiarioInput {
  primerNombre: string;
  segundoNombre?: string | null;
  primerApellido: string;
  segundoApellido?: string | null;
  numeroId: string;
  fechaNacimiento?: string | null;
  email?: string | null;
  celular?: string | null;
  domicilio?: string | null;
  ciudad?: string | null;
  campaign?: string | null;
  /** Salón del curso elegido (obligatorio si el horario lo comparten varios salones). */
  salon?: string | null;
  tipoCurso?: string | null;
  horarioCurso?: string | null;
  apoderado?: string | null;
  apoderadoTelefono?: string | null;
  apoderadoMail?: string | null;
  userLogin?: string | null;
}

/**
 * Inserta UN beneficiario completo dentro de una transacción:
 *   PEOPLE (inactivo, con el curso REAL) + ACADEMICA (curso puente WELCOME, inactiva)
 *   + USUARIOS_ROLES (login bloqueado, activo=false).
 *
 * Es la única definición de "cómo nace un beneficiario en MOSAICO". La usan:
 *   - createFullContract (Crear Contrato / Migrar Contrato) por cada beneficiario.
 *   - POST /api/postgres/people/[id]/beneficiario (agregar a un contrato existente).
 * Tenerla en un solo lugar evita que un beneficiario agregado después quede sin
 * curso, sin login o fuera del puente WELCOME.
 *
 * NO toca los cupos — el llamador debe invocar `incrementarCupoCurso` después del
 * commit (best-effort, igual que Crear Contrato).
 *
 * `confirmarCupo` decide si el beneficiario OCUPA el cupo desde ya:
 *   - `false` (Crear Contrato, el flujo comercial): nace **provisional**. Se guarda
 *     su curso y horario, pero el salón no se reserva ni se valida — eso ocurre
 *     cuando Comercial marca el contrato "listo" (`gestion-cupo.service`).
 *   - `true` (Migrar Contrato, importar PDF, bulk y el alta sobre un contrato que
 *     YA está listo): son ventas ya cerradas, así que ocupan el asiento en el
 *     acto y por eso sí se valida el cupo aquí.
 *
 * `exigirMatriculaAbierta` lo pone SÓLO el flujo comercial (Crear Contrato) y sólo
 * cuando el contrato no es extemporáneo. La pantalla ya filtra los cursos, pero lo
 * hace al cargar: un comercial con el wizard abierto desde antes de las 09:00 del
 * lunes podría guardar después del corte. Las vías de back-office no lo piden — ahí
 * se están registrando ventas ya cerradas, de campañas que suelen estar cerradas.
 */
export async function insertBeneficiarioTx(
  client: any,
  args: {
    b: BeneficiarioInput;
    titularId: string;
    contrato: string;
    plataforma: string | null;
    vigencia: any;
    finalContrato: string | null;
    confirmarCupo?: boolean;
    confirmadoPor?: string | null;
    exigirMatriculaAbierta?: boolean;
  }
): Promise<any> {
  // El documento y los teléfonos se normalizan AQUÍ, en el punto donde se
  // escriben, y no sólo en el formulario: por esta función entran también Migrar
  // Contrato, el importador de PDF y el alta masiva, que no pasan por ningún
  // input. Un "8.986.549-2" guardado tal cual es una persona DISTINTA de
  // "89865492" para toda consulta posterior — buscador, regla de inscripción y
  // cruces con ACADEMICA comparan el texto.
  const b: BeneficiarioInput = {
    ...args.b,
    numeroId: normalizeNumeroId(args.b.numeroId),
    celular: normalizeTelefonoOrNull(args.b.celular),
    apoderadoTelefono: normalizeTelefonoOrNull(args.b.apoderadoTelefono),
    // El curso es la llave del salón y el catálogo lo guarda en MAYÚSCULAS: un
    // "senpai" llegado por Subir Lote no encontraba su salón y el alumno quedaba
    // sin curso real.
    tipoCurso: args.b.tipoCurso ? String(args.b.tipoCurso).trim().toUpperCase() : args.b.tipoCurso,
  };
  const { titularId, contrato, plataforma, vigencia, finalContrato } = args;
  const confirmarCupo = args.confirmarCupo === true;
  const benefId = ids.person();

  // Resolver el curso desde CURSOS_CAMPAIGN: salón + inicioCurso + cupos
  let salon: string | null = null;
  let inicioCurso: string | null = null;
  if (b.campaign && b.tipoCurso && b.horarioCurso) {
    // Con salón la referencia es única; sin él sólo vale si el horario es de un único
    // curso (si lo comparten varios, resolverCurso lanza y pide el salón).
    const crRow = await resolverCurso<any>(client, {
      campaign: b.campaign, tipoCurso: b.tipoCurso, horarioCurso: b.horarioCurso, salon: b.salon,
    }, {
      columnas: `"_id", "salon", "inicioCurso", COALESCE("numeroUsuarios", 0) AS cupos,
              (SELECT MIN(c2."inicioCurso"::text) FROM "CURSOS_CAMPAIGN" c2
                WHERE c2."campaign" = "CURSOS_CAMPAIGN"."campaign") AS "inicioCampanaCursos"`,
    });
    const cr = { rows: crRow ? [crRow] : [] as any[] };
    salon = cr.rows[0]?.salon || null;
    inicioCurso = cr.rows[0]?.inicioCurso || null;

    // ── Matrícula ──
    // El corte (lunes siguiente al de inicio, 09:00 de Chile) se comprueba aquí y
    // no sólo en el filtro de la pantalla, que se calcula al cargarla.
    if (args.exigirMatriculaAbierta === true && cr.rows[0]) {
      const inicioCamp = cr.rows[0].inicioCampanaCursos || inicioCurso;
      if (!matriculaAbierta(inicioCamp)) {
        const corte = corteMatricula(inicioCamp).replace('T', ' ');
        throw new ValidationError(
          `La matrícula de ${b.campaign} cerró el ${corte} (hora de Chile). ` +
          `Elige una campaña en matrícula, o marca EXTEMPORÁNEA si la venta corresponde a ésta.`
        );
      }
    }

    // ── Cupo ──
    // Sólo se valida cuando el beneficiario va a OCUPAR el asiento en el acto
    // (`confirmarCupo`). En el flujo comercial el curso es provisional hasta
    // "Dejar listo", así que aquí no se valida ni se reserva: comprobar el cupo
    // contra un salón que todavía no se está ocupando sólo frenaría ventas que
    // después se resuelven cambiando el horario.
    // El conteo corre dentro de la MISMA transacción, así que dos hermanos del
    // mismo contrato al mismo curso se cuentan uno tras otro.
    if (confirmarCupo) {
      // El guard bloquea el salón antes de contar: sin el lock, dos altas
      // simultáneas al último asiento lo leerían libre las dos.
      await asegurarCupoSalon(client, {
        campaign: b.campaign, tipoCurso: b.tipoCurso, horarioCurso: b.horarioCurso, salon,
      });
    }
  }

  // userLogin del estudiante (viene del wizard; fallback server-side). 10 chars,
  // es el IDENTIFICADOR DE LOGIN → se garantiza único. Se verifica en USUARIOS_ROLES
  // (índice único) Y en ACADEMICA, porque los estudiantes con login omitido (hermanos
  // menores que comparten email) guardan su userLogin sólo en ACADEMICA — mirar ambas
  // evita colisiones futuras. La query corre dentro de la transacción, así que también
  // ve los beneficiarios ya insertados en este mismo contrato. Regenera hasta 6 veces.
  let userLogin = String(b.userLogin || generateUserLogin(b.primerNombre, b.primerApellido, b.numeroId)).slice(0, 10);
  for (let intento = 0; intento < 6; intento++) {
    const dup = await client.query(
      `SELECT 1 FROM "USUARIOS_ROLES" WHERE "userLogin"=$1
       UNION ALL
       SELECT 1 FROM "ACADEMICA" WHERE "userLogin"=$1
       LIMIT 1`,
      [userLogin]
    );
    if (dup.rows.length === 0) break;
    userLogin = generateUserLogin(b.primerNombre, b.primerApellido, b.numeroId);
  }

  // Curso REAL → primer módulo/lección (de NIVELES por curso). Va a PEOPLE.
  let realNivel = '';
  let realStep = '';
  if (b.tipoCurso) {
    const nr = await client.query(
      `SELECT "code", "step" FROM "NIVELES" WHERE "curso"=$1 ORDER BY "orden" NULLS LAST, "step" LIMIT 1`,
      [b.tipoCurso]
    );
    realNivel = nr.rows[0]?.code || '';
    realStep = nr.rows[0]?.step || '';
  }
  // Módulo del curso puente WELCOME según el curso real: IMPULSA → IMPULSA, resto → MOSAICO.
  const welcomeModulo = welcomeModuloForCurso(b.tipoCurso);

  // Apoderado: en SENPAI el alumno suele ser adulto y firma su propio contrato,
  // así que la ficha nace sin apoderado. Si el TITULAR es el propio beneficiario,
  // el apoderado por defecto es él mismo (es la misma persona, no se inventa
  // contacto). El titular ya está insertado en esta misma transacción.
  let apoderado = b.apoderado || null;
  let apoderadoTelefono = b.apoderadoTelefono || null;
  let apoderadoMail = b.apoderadoMail || null;
  if (!apoderadoTelefono && apoderadoPorDefectoEsTitular(b.tipoCurso)) {
    const tr = await client.query(
      `SELECT "numeroId","primerNombre","segundoNombre","primerApellido","segundoApellido","celular","email"
         FROM "PEOPLE" WHERE "_id" = $1`,
      [titularId]
    );
    const tit = tr.rows[0];
    const resuelto = resolverApoderado({ ...b, tipoCurso: b.tipoCurso, apoderadoTelefono: null }, tit);
    if (resuelto.origen === 'titular') {
      apoderado = apoderado || resuelto.nombre;
      apoderadoTelefono = resuelto.telefono;
      apoderadoMail = apoderadoMail || resuelto.email || null;
    }
  }

  // 1. PEOPLE beneficiario — nace INACTIVO. Guarda el CURSO REAL.
  const benefResult = await client.query(
    `INSERT INTO "PEOPLE" ("_id", "numeroId", "primerNombre", "segundoNombre", "primerApellido", "segundoApellido",
      "email", "celular", "fechaNacimiento", "domicilio", "ciudad", "titularId",
      "tipoUsuario", "contrato", "plataforma", "estadoInactivo",
      "vigencia", "fechaContrato", "finalContrato", "tipoCurso", "horarioCurso", "campaign", "salon", "nivel", "step", "userLogin",
      "apoderado", "apoderadoTelefono", "apoderadoMail", "origen",
      "cupoConfirmado", "cupoConfirmadoPor", "cupoConfirmadoEn", "cupoReservadoHasta", "_createdDate", "_updatedDate")
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$25,$26,$10,'BENEFICIARIO',$11,$12,true,$13,(NOW() AT TIME ZONE '${TZ_OPERACION}')::date,$14::date,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,'POSTGRES',
             $27, CASE WHEN $27 THEN $28 ELSE NULL END, CASE WHEN $27 THEN NOW() ELSE NULL END,
             -- El asiento queda RESERVADO mientras se cierra el contrato. Si no se
             -- marca listo dentro del plazo, caduca solo (la ocupación se calcula
             -- al leer). Las altas de back-office ya confirman el cupo, así que no
             -- necesitan reserva.
             CASE WHEN $27 THEN NULL ELSE NOW() + ($29 || ' minutes')::interval END,
             NOW(),NOW()) RETURNING *`,
    [benefId, b.numeroId, b.primerNombre, b.segundoNombre || null,
     b.primerApellido, b.segundoApellido || null,
     b.email || null, b.celular || null, b.fechaNacimiento || null, titularId,
     contrato, plataforma || null, vigencia || null, finalContrato,
     b.tipoCurso || null, b.horarioCurso || null, b.campaign || null, salon, realNivel, realStep, userLogin,
     apoderado, apoderadoTelefono, apoderadoMail,
     b.domicilio || null, b.ciudad || null,
     confirmarCupo, args.confirmadoPor || 'creacion', String(RESERVA_CUPO_MIN)]
  );

  // 2. ACADEMICA del beneficiario — INACTIVO, nace en el curso puente WELCOME.
  // Una ficha POR CONTRATO: si el alumno vuelve con un contrato nuevo, la ficha del
  // anterior (con su historia) no se reusa — se crea la de este contrato.
  const exA = await client.query(
    `SELECT "_id" FROM "ACADEMICA" WHERE "numeroId"=$1 AND ${esFichaDeSql('$2', '$3')} LIMIT 1`,
    [b.numeroId, benefId, contrato]);
  if (exA.rows.length === 0) {
    const academicId = ids.academic();
    await client.query(
      `INSERT INTO "ACADEMICA" (
         "_id", "studentId", "numeroId", "primerNombre", "segundoNombre", "primerApellido", "segundoApellido",
         "email", "celular", "nivel", "step", "plataforma", "estadoInactivo", "tipoUsuario",
         "contrato", "usuarioId", "peopleId", "campaign", "curso", "salon", "inicioCurso", "userLogin",
         "_createdDate", "_updatedDate"
       ) VALUES ($1,$13,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,true,'BENEFICIARIO',$12,$13,$14,$15,'WELCOME','Salon 00',$16::date,$17,NOW(),NOW())`,
      [academicId, b.numeroId, b.primerNombre, b.segundoNombre || null,
       b.primerApellido, b.segundoApellido || null,
       b.email || null, b.celular || null, welcomeModulo, 'Leccion 00', plataforma || null,
       contrato, benefId, benefId, b.campaign || null, inicioCurso, userLogin]
    );
  }

  // 3. USUARIOS_ROLES — SIEMPRE una cuenta por beneficiario, identificada por
  //    `userLogin` (NUNCA se salta un hermano). Login BLOQUEADO (activo=false),
  //    clave placeholder=numeroId; el cron `activate-academica` lo enciende.
  //    Fase 2: la IDENTIDAD del alumno es su `userLogin`. El email es SOLO contacto
  //    (del apoderado) y PUEDE repetirse entre hermanos — `USUARIOS_ROLES.email` ya
  //    NO es UNIQUE. Se guarda el email REAL tal cual (sin sintético). Sólo se usa
  //    un placeholder `<userLogin>@est.mosaico.cl` cuando el email viene vacío, para
  //    cumplir la restricción NOT NULL de la columna.
  const yaTieneCuenta = await client.query(
    `SELECT 1 FROM "USUARIOS_ROLES" WHERE "userLogin"=$1 LIMIT 1`, [userLogin]
  );
  if (yaTieneCuenta.rows.length === 0) {
    const email = (b.email || '').trim() || `${userLogin}@est.mosaico.cl`;
    await client.query(
      `INSERT INTO "USUARIOS_ROLES" ("_id","email","password","nombre","apellido","celular",
        "numberid","contrato","plataforma","userLogin","rol","activo","origen",
        "fechaCreacion","fechaActualizacion","_createdDate","_updatedDate")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'ESTUDIANTE',false,'POSTGRES',NOW(),NOW(),NOW(),NOW())`,
      [randomUUID(), email, b.numeroId, b.primerNombre, b.primerApellido || null,
       b.celular || null, b.numeroId, contrato, plataforma || null, userLogin]
    );
  }

  return benefResult.rows[0];
}

/**
 * Registra al asesor comercial del contrato en EQUIPO_COMERCIAL (nombre + correo +
 * plataforma), construyendo el catálogo del equipo comercial a medida que se vende.
 *
 * Por qué existe: `PEOPLE.asesor` guarda el NOMBRE del comercial, no su correo, y
 * los asesores no están en USUARIOS_ROLES → el correo del ejecutivo no se podía
 * resolver y salía vacío en el PDF del contrato. Con esto, cada contrato deja el
 * par nombre→correo registrado y `getAsesorInfo` puede resolverlo (incluso para
 * contratos viejos que sólo tienen el nombre).
 *
 * Es alta de CATÁLOGO: NO crea login. El alta con login vive en
 * `/admin/roles/create` → `POST /api/admin/equipo-comercial`; crear cuentas activas
 * sólo porque alguien tecleó un nombre en un contrato sería un agujero de
 * seguridad. Se marca `origen='CONTRATO'` para distinguir ambos orígenes.
 *
 * Si el correo ya existe NO se toca la fila (decisión de negocio): un typo en un
 * contrato no debe pisar el registro oficial de alguien dado de alta por un admin.
 *
 * Best-effort: nunca debe romper la creación del contrato.
 */
export async function registrarAsesorEnEquipoComercial(titular: any, liderDado?: LiderComercial | null): Promise<void> {
  const nombre = String(titular?.asesor || '').trim();
  const correo = String(titular?.asesorMail || '').trim();
  const plataforma = String(titular?.plataforma || '').trim();

  // Sin correo válido no hay fila que crear (EQUIPO_COMERCIAL.correo es NOT NULL).
  if (!nombre || !correo || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(correo)) return;

  // Líder-tope del asesor (escalera del CRM). Se resuelve si no vino dado. Best-effort.
  let lider = liderDado;
  if (lider === undefined) {
    try { lider = await resolverLiderComercial(correo, nombre); } catch { lider = null; }
  }

  try {
    // ON CONFLICT sobre el índice único de LOWER(TRIM(correo)): nombre/correo NO se
    // pisan (respeta el alta oficial de un admin), pero SÍ se refresca el líder.
    // COALESCE evita borrar un líder existente si el CRM no respondió (lider null).
    await query(
      `INSERT INTO "EQUIPO_COMERCIAL"
         ("_id","nombre","correo","plataforma","rol","activo","origen","lider","liderCorreo","_createdDate","_updatedDate")
       VALUES ($1,$2,$3,$4,'COMERCIAL',true,'CONTRATO',$5,$6,NOW(),NOW())
       ON CONFLICT (LOWER(TRIM("correo"))) DO UPDATE
         SET "lider" = COALESCE(EXCLUDED."lider", "EQUIPO_COMERCIAL"."lider"),
             "liderCorreo" = COALESCE(EXCLUDED."liderCorreo", "EQUIPO_COMERCIAL"."liderCorreo"),
             "_updatedDate" = NOW()`,
      [ids.comercial(), nombre, correo, plataforma || null, lider?.nombre || null, lider?.correo || null]
    );
  } catch (err: any) {
    console.warn('[contract-creation] no se pudo registrar el asesor en EQUIPO_COMERCIAL:', err?.message || err);
  }
}

/** Incrementa el cupo del curso (+1). Best-effort — no rompe la creación si falla. */
export async function incrementarCupoCurso(campaign?: string | null, tipoCurso?: string | null, horarioCurso?: string | null, salon?: string | null) {
  if (!campaign || !tipoCurso || !horarioCurso) return;
  try {
    await query(
      `UPDATE "CURSOS_CAMPAIGN"
         SET "usuInscritos" = COALESCE("usuInscritos", 0) + 1, "_updatedDate" = NOW()
       WHERE "campaign" = $1 AND "tipoCurso" = $2 AND "horarioCurso" = $3
         AND ($4::text IS NULL OR "salon" = $4)`,
      [campaign, tipoCurso, horarioCurso, normalizarSalon(salon)]
    );
  } catch (err: any) {
    console.warn('[contract-creation] no se pudo incrementar usuInscritos:', err?.message || err);
  }
}

export interface CreateContractInput {
  /** Número de contrato ya resuelto (auto-generado o digitado manualmente). */
  contrato: string;
  titular: any;
  financial: any;
  beneficiarios: any[];
  titularEsBeneficiario: boolean;
  /** tipoPlan normalizado (Contado/Credito/Colaborador) o null. */
  tipoPlan: TipoPlan | null;
  /** email del usuario que crea/migra — createdBy + fallback de gestorRecaudo. */
  createdBy: string;
  /** YYYY-MM-DD en TZ local del cliente para fechaPago/fechaValidacion (opcional). */
  clientToday?: string | null;
  /**
   * ¿Se exige que la campaña siga EN MATRÍCULA? Lo pone sólo Crear Contrato (el
   * flujo comercial). Las vías de back-office —Migrar Contrato, importar PDF,
   * bulk— registran ventas ya cerradas, casi siempre de campañas cerradas.
   * Un contrato marcado EXTEMPORÁNEA lo desactiva: para eso existe la casilla.
   */
  exigirMatriculaAbierta?: boolean;
  /**
   * ¿Los beneficiarios OCUPAN el cupo desde ya? Por defecto **no**: en el flujo
   * comercial el curso es provisional hasta que se marque "listo".
   * Las herramientas de back-office (Migrar Contrato, importar PDF, bulk) lo
   * pasan en `true` — son ventas ya cerradas, no borradores.
   */
  confirmarCupo?: boolean;
}

/**
 * Crea el contrato completo (titular + beneficiarios + académico + financiero).
 * Asume que el llamador YA validó: contrato no vacío/no duplicado, y la regla de
 * numeroId (dup en formulario / dup existente salvo titular-beneficiario).
 */
export async function createFullContract(input: CreateContractInput) {
  const { contrato, financial, beneficiarios, titularEsBeneficiario, tipoPlan, createdBy, clientToday } = input;
  // Mismo criterio que en `insertBeneficiarioTx`: el titular se normaliza en el
  // punto de escritura. Sus cinco teléfonos (propio, fijo, apoderado y las dos
  // referencias) quedan en puros dígitos — que es lo que ya espera Whapi.
  const titular = {
    ...input.titular,
    numeroId: normalizeNumeroId(input.titular?.numeroId),
    celular: normalizeTelefonoOrNull(input.titular?.celular),
    telefono: normalizeTelefonoOrNull(input.titular?.telefono),
    apoderadoTelefono: normalizeTelefonoOrNull(input.titular?.apoderadoTelefono),
    telefonoRefUno: normalizeTelefonoOrNull(input.titular?.telefonoRefUno),
    telefonoRefDos: normalizeTelefonoOrNull(input.titular?.telefonoRefDos),
  };

  // finalContrato = hoy + vigencia meses (misma regla que Crear Contrato).
  // "Hoy" es el día de CHILE, igual que fechaContrato (que se guarda con
  // NOW() AT TIME ZONE TZ_OPERACION): con el día UTC, un contrato creado
  // después de las 21:00 (verano) quedaba fechado el día siguiente.
  const vigenciaMeses = parseInt(financial?.vigencia || '0', 10);
  const finalContrato = vigenciaMeses > 0 ? addMonths(hoyEnChile(), vigenciaMeses) : null;

  const created: any = { contrato, titular: null, beneficiarios: [] };

  // Construir lista de beneficiarios (incluye al titular si titularEsBeneficiario).
  const allBeneficiarios: any[] = [];
  if (titularEsBeneficiario) {
    allBeneficiarios.push({
      primerNombre: titular.primerNombre,
      segundoNombre: titular.segundoNombre,
      primerApellido: titular.primerApellido,
      segundoApellido: titular.segundoApellido,
      numeroId: titular.numeroId,
      fechaNacimiento: titular.fechaNacimiento,
      email: titular.email,
      celular: titular.celular,
      tipoCurso: titular.tipoCurso,
      horarioCurso: titular.horarioCurso,
      salon: titular.salon,
      campaign: titular.campaign,
      userLogin: titular.userLogin,
    });
  }
  if (beneficiarios?.length) allBeneficiarios.push(...beneficiarios);

  const titularId = ids.person();
  const titularCampaign: string | null = (allBeneficiarios.find((x: any) => x?.campaign)?.campaign as string) || (titular as any).campaign || null;
  await transaction(async (client) => {
    // 1. TITULAR
    const titularResult = await client.query(
      `INSERT INTO "PEOPLE" ("_id", "numeroId", "primerNombre", "segundoNombre", "primerApellido", "segundoApellido",
        "email", "celular", "telefono", "fechaNacimiento", "domicilio", "ciudad",
        "plataforma", "ingresos", "empresa", "cargo", "genero",
        "referenciaUno", "parentezcoRefUno", "telefonoRefUno", "referenciaDos", "parentezcoRefDos", "telefonoRefDos",
        "asesor", "asesorMail", "tipoUsuario", "contrato", "vigencia", "fechaContrato", "finalContrato", "plan",
        "apoderado", "apoderadoTelefono", "apoderadoMail", "esCursoImpulsa", "extemporanea", "modulo", "campaign", "origen", "_createdDate", "_updatedDate")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$34,'TITULAR',$25,$26,(NOW() AT TIME ZONE '${TZ_OPERACION}')::date,$27::date,$28,$29,$30,$31,$32,$33,$35,$36,'POSTGRES',NOW(),NOW()) RETURNING *`,
      [titularId, titular.numeroId, titular.primerNombre, titular.segundoNombre || null,
       titular.primerApellido, titular.segundoApellido || null,
       titular.email || null, titular.celular || null, titular.telefono || null,
       titular.fechaNacimiento || null, titular.domicilio || null, titular.ciudad || null,
       titular.plataforma || null, titular.ingresos || null, titular.empresa || null, titular.cargo || null, titular.genero || null,
       titular.referenciaUno || null, titular.parentezcoRefUno || null, titular.telRefUno || null,
       titular.referenciaDos || null, titular.parentezcoRefDos || null, titular.telRefDos || null,
       titular.asesor || null, contrato, financial?.vigencia || null, finalContrato, tipoPlan,
       titular.apoderado || null, titular.apoderadoTelefono || null, titular.apoderadoMail || null, titular.esCursoImpulsa === true, titular.extemporanea === true,
       titular.asesorMail || null,
       // Contrato "Módulo" (vigencia fija de 3 meses). Vive sólo en el titular.
       financial?.modulo === true,
       // Campaña en que NACE el contrato: la del primer beneficiario. No cambia luego,
       // aunque los alumnos se muevan de campaña por ajustes de curso.
       titularCampaign]
    );
    created.titular = titularResult.rows[0];

    // Las altas de back-office (Migrar, importar PDF, bulk) son ventas ya
    // cerradas: nacen con el cupo tomado y con la gestión comercial dada por
    // hecha. Sin esto no podrían aprobarse, porque aprobar exige el contrato
    // listo (ver `approval.service`).
    // `altaMigracion` las distingue de las ventas del comercial: es lo que lista
    // la pestaña «Migración» del Centro de Aprobaciones.
    if (input.confirmarCupo === true) {
      await client.query(
        `UPDATE "PEOPLE" SET "gestionContratoListo"=true, "gestionContratoListoBy"=$2,
                             "gestionContratoListoDate"=NOW(), "altaMigracion"=true
          WHERE "_id"=$1`,
        [titularId, input.createdBy]
      );
    }

    // 3. BENEFICIARIOS — PEOPLE (inactivo) + ACADEMICA (inactivo) + USUARIOS_ROLES (activo=false)
    for (const b of allBeneficiarios) {
      const row = await insertBeneficiarioTx(client, {
        b,
        titularId,
        contrato,
        plataforma: titular.plataforma || null,
        vigencia: financial?.vigencia || null,
        finalContrato,
        confirmarCupo: input.confirmarCupo === true,
        confirmadoPor: input.createdBy,
        exigirMatriculaAbierta: input.exigirMatriculaAbierta === true && titular?.extemporanea !== true,
      });
      created.beneficiarios.push(row);
    }
  });

  // Incrementar usuInscritos (+1) en CURSOS_CAMPAIGN por cada inscrito. Best-effort.
  for (const b of allBeneficiarios) {
    await incrementarCupoCurso(b.campaign, b.tipoCurso, b.horarioCurso, b.salon);
  }

  // Resolver el líder-tope del asesor en la escalera del CRM (best-effort; si el
  // CRM no responde queda null y NO bloquea la creación del contrato).
  let liderComercial: LiderComercial | null = null;
  try {
    liderComercial = await resolverLiderComercial(titular.asesorMail, titular.asesor);
  } catch { liderComercial = null; }

  // Guardar el líder como snapshot del contrato en el titular (para reportar por líder).
  if (liderComercial) {
    try {
      await query(
        `UPDATE "PEOPLE" SET "liderComercial"=$2, "liderComercialCorreo"=$3, "_updatedDate"=NOW() WHERE "_id"=$1`,
        [titularId, liderComercial.nombre, liderComercial.correo]
      );
      if (created.titular) {
        created.titular.liderComercial = liderComercial.nombre;
        created.titular.liderComercialCorreo = liderComercial.correo;
      }
    } catch (err: any) {
      console.warn('[contract-creation] no se pudo guardar liderComercial en el titular:', err?.message || err);
    }
  }

  // Escalera comercial completa del día de la matrícula (Libro de Producción) + filial del
  // asesor: foto en el titular. Best-effort, nunca pisa un dato ya cargado.
  try {
    const esc = await resolverEscalera(titular.asesorMail, titular.asesor);
    const correoAs = String(titular.asesorMail || '').trim().toLowerCase();
    await query(
      `UPDATE "PEOPLE" SET
         "fullExecutive"   = COALESCE(NULLIF("fullExecutive",''),   $2),
         "jefeGrupo"       = COALESCE(NULLIF("jefeGrupo",''),       $3),
         "gerente"         = COALESCE(NULLIF("gerente",''),         $4),
         "gerenteDivision" = COALESCE(NULLIF("gerenteDivision",''), $5),
         "salesManager"    = COALESCE(NULLIF("salesManager",''),    $6),
         "filial"          = COALESCE(NULLIF("filial",''), $8, (SELECT "filial" FROM "EQUIPO_COMERCIAL" WHERE LOWER(TRIM("correo")) = $7 LIMIT 1)),
         "_updatedDate" = NOW()
       WHERE "_id" = $1`,
      [titularId, esc?.fullExecutive || null, esc?.jefeGrupo || null, esc?.gerente || null,
       esc?.gerenteDivision || null, esc?.salesManager || null, correoAs, esc?.filial || null]
    );
  } catch (err: any) {
    console.warn('[contract-creation] no se pudo guardar la escalera comercial:', err?.message || err);
  }

  // Registrar al asesor (nombre + correo + líder) en EQUIPO_COMERCIAL. Best-effort.
  await registrarAsesorEnEquipoComercial(titular, liderComercial);

  // 4. FINANCIERO
  if (financial && financial.totalPlan) {
    const finResult = await query(
      `INSERT INTO "FINANCIEROS" ("_id", "contrato", "totalPlan", "numeroCuotas", "valorCuota",
        "pagoInscripcion", "saldo", "fechaPago", "medioPago", "vigencia", "plan",
        "origen", "_createdDate", "_updatedDate")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'POSTGRES',NOW(),NOW()) RETURNING *`,
      [ids.financial(), contrato, financial.totalPlan || 0, financial.numeroCuotas || 0,
       financial.valorCuota || 0, financial.pagoInscripcion || 0, financial.saldo || 0,
       financial.fechaPago || null, financial.medioPago || null, financial.vigencia || null,
       tipoPlan]
    );
    created.financiero = finResult.rows[0];

    // 5. PAGOS_TITULARES cuota #0 (la inscripción) — best effort.
    //
    // Nace SIN verificar (validado=false), igual que cualquier otra cuota: el
    // contrato firmado dice que se pactó la inscripción, no que el dinero haya
    // entrado. Recaudos la verifica en Centro de Validación › Verificación
    // Inscripción y sólo entonces pasa a Facturación.
    //
    // Antes nacía validada a nombre de quien creó el contrato, así que esa
    // pestaña estaba siempre vacía y el control no existía en la práctica.
    // Consecuencia buscada: mientras no se verifique, el Saldo a la Fecha del
    // titular muestra el plan completo — syncFinancieroSaldo sólo suma lo
    // validado, que es la misma regla que ya rige para las cuotas normales.
    try {
      const totalPlanNum    = parseMoney(financial.totalPlan);
      const inscripcionNum  = parseMoney(financial.pagoInscripcion);
      const saldoNum        = parseMoney(financial.saldo);
      const valorCuotaNum   = parseMoney(financial.valorCuota);

      // El correo del comercial vive en `asesorMail`; `asesor` es su NOMBRE.
      // (Antes se leía de `asesor` y sólo funcionaba porque el puente CRM
      // metía el email en ese campo por error.)
      const comercialEmail = (titular.asesorMail || createdBy || '').trim().toLowerCase();
      let comercialId: string | null = null;
      if (comercialEmail) {
        const found = await query(
          `SELECT "_id" FROM "USUARIOS_ROLES" WHERE LOWER("email") = $1 LIMIT 1`,
          [comercialEmail]
        );
        comercialId = found.rows[0]?._id ?? comercialEmail;
      }

      const cuotasTotalNum = parseInt(String(financial.numeroCuotas ?? 0), 10) || 0;
      const fechaPagoCliente = (typeof clientToday === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(clientToday))
        ? clientToday
        : null;

      const pagoResult = await query(
        `INSERT INTO "PAGOS_TITULARES" (
           "_id", "idPeople", "numeroId", "gestorRecaudo", "plataforma",
           "fechaPago", "fechaVencimiento", "numCuota", "cuotasTotal", "vlrTotalProg",
           "valorCuota", "valorPagado", "inscripcion", "saldo", "descuento",
           "medioPago", "documentosAdjuntos",
           "validado", "fechaValidacion", "validadoPor",
           "createdBy", "tipoCartera", "plan", "_createdDate", "_updatedDate"
         ) VALUES (
           $1, $2, $3, $4, $5,
           COALESCE($15::date, CURRENT_DATE), $6::date, 0, $7, $8,
           $9, $10, $11, $12, 0,
           $13, '[]'::jsonb,
           false, NULL, NULL,
           $14, 'normal', $16, NOW(), NOW()
         ) RETURNING "_id"`,
        [
          ids.payment(),
          titularId,
          titular.numeroId,
          comercialId,
          titular.plataforma || null,
          financial.fechaPago || null,
          cuotasTotalNum,
          totalPlanNum,
          valorCuotaNum,
          inscripcionNum, // valorPagado
          inscripcionNum, // inscripcion
          saldoNum,
          financial.medioPago || null,
          createdBy,
          fechaPagoCliente,
          tipoPlan, // $16
        ]
      );
      created.pagoInicial = pagoResult.rows[0];

      await syncFinancieroSaldo(titularId);
    } catch (err: any) {
      console.warn(`[contract-creation] PAGOS_TITULARES cuota#0 falló para ${contrato}:`, err?.message || err);
    }
  }

  return { ...created, titularId };
}
