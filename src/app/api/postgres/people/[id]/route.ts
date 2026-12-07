import { NextRequest } from 'next/server';
import { query, queryOne, queryMany, parseJsonbFields } from '@/lib/postgres';
import { handler, handlerWithAuth, successResponse } from '@/lib/api-helpers';
import { NotFoundError, ValidationError } from '@/lib/errors';
import { buildDynamicUpdate } from '@/lib/query-builder';
import { normalizeTelefonoOrNull } from '@/lib/telefono-normalize';
import { registrarEventoContrato, diffCampos } from '@/lib/contrato-eventos';
import { vigenciaValida, mensajeVigenciaInvalida } from '@/lib/vigencia-modulo';
import { registrarCambioAprobacion, nombreDe } from '@/lib/aprobacion-audit';
import { exigeComentarioEstado, comentarioValido, mensajeComentarioEstado } from '@/lib/comentario-aprobacion';
import { fichaDePersonaSql, esFichaDeSql, ORDEN_FICHA } from '@/lib/ficha-academica';

/**
 * GET /api/postgres/people/[id]
 *
 * Get a person by ID with all their data
 * Returns person data, financial data (if contract exists), and related persons
 */
export const GET = handler(async (
  request: Request,
  { params }: { params: Record<string, string> }
) => {
  const personId = params.id;
  console.log('🔍 [PostgreSQL People] Getting person by ID:', personId);

  // Get person by _id
  const person = await queryOne(
    `SELECT * FROM "PEOPLE" WHERE "_id" = $1`,
    [personId]
  );

  if (!person) throw new NotFoundError('Person', personId);

  // Parse JSONB fields
  const parsedPerson = parseJsonbFields(person, [
    'onHoldHistory',
    'extensionHistory',
    'documentacion',
  ]);

  console.log('✅ [PostgreSQL People] Found person:', {
    id: parsedPerson?._id,
    nombre: `${parsedPerson?.primerNombre} ${parsedPerson?.primerApellido}`,
    tipoUsuario: parsedPerson?.tipoUsuario,
  });

  // Campaña: los beneficiarios la traen en su fila; el TITULAR la toma de un
  // beneficiario de su contrato (para mostrarla en la ficha).
  if (!parsedPerson.campaign && parsedPerson?.contrato) {
    try {
      const camp = await queryOne(
        `SELECT "campaign" FROM "PEOPLE"
         WHERE "contrato" = $1 AND "tipoUsuario" = 'BENEFICIARIO' AND "campaign" IS NOT NULL LIMIT 1`,
        [parsedPerson.contrato]
      );
      if (camp?.campaign) parsedPerson.campaign = camp.campaign;
    } catch (e) { /* non-critical */ }
  }

  // Look up login password from USUARIOS_ROLES by email
  if (parsedPerson?.email) {
    try {
      const userLogin = await queryOne(
        `SELECT "password" FROM "USUARIOS_ROLES" WHERE "email" = $1`,
        [parsedPerson.email]
      );
      if (userLogin?.password) {
        const isBcrypt = userLogin.password.startsWith('$2a$') || userLogin.password.startsWith('$2b$') || userLogin.password.startsWith('$2y$');
        parsedPerson.claveLogin = isBcrypt ? '(Encriptada)' : userLogin.password;
      }
    } catch (e) {
      // Non-critical
    }
  }

  // Get financial data if contract exists
  let financialData = null;
  if (parsedPerson?.contrato) {
    const financial = await queryOne(
      `SELECT * FROM "FINANCIEROS" WHERE "contrato" = $1 ORDER BY "_createdDate" DESC LIMIT 1`,
      [parsedPerson.contrato]
    );
    if (financial) {
      financialData = financial;
      console.log('✅ [PostgreSQL People] Found financial data for contract:', parsedPerson.contrato);
    }
  }

  // Get related persons (beneficiaries or titular)
  let relatedPersons: any[] = [];
  try {
    if (parsedPerson?.tipoUsuario === 'TITULAR') {
      // Get beneficiaries for this titular
      const beneficiaries = await queryMany(
        `SELECT
          "_id",
          "numeroId",
          "primerNombre",
          "segundoNombre",
          "primerApellido",
          "segundoApellido",
          "celular",
          "telefono",
          "email",
          "fechaNacimiento",
          "domicilio",
          "ciudad",
          "apoderado",
          "apoderadoTelefono",
          "apoderadoMail",
          "estadoInactivo",
          "aprobacion",
          "nivel",
          "step",
          "tipoCurso",
          "salon",
          "horarioCurso",
          "campaign",
          "cupoLiberado",
          -- Cómo salió del salón: el badge de cupo y el botón "Activar" se deciden
          -- con esto. Un inactivado por admin NO ocupa cupo (regla lib/cupo) aunque
          -- "cupoLiberado" siga en false, y si salió por REEMPLAZO no se le ofrece
          -- volver, porque su asiento ya es de otro.
          "suspenddata",
          "cupoHistory",
          "fechaOnHold",
          "_createdDate"
        FROM "PEOPLE"
        WHERE "contrato" = $1
          AND "tipoUsuario" = 'BENEFICIARIO'
        ORDER BY "primerNombre" ASC`,
        [parsedPerson.contrato]
      );

      // Check if each beneficiary exists in ACADEMICA
      for (const ben of beneficiaries) {
        const academicCheck = await queryOne(
          `SELECT "_id" FROM "ACADEMICA" WHERE "numeroId" = $1 AND ${esFichaDeSql('$2', '$3')} ORDER BY ${ORDEN_FICHA} LIMIT 1`,
          [ben.numeroId, ben._id, ben.contrato || parsedPerson.contrato || '']
        );

        const nombreCompleto = [
          ben.primerNombre,
          ben.segundoNombre,
          ben.primerApellido,
          ben.segundoApellido,
        ]
          .filter(Boolean)
          .join(' ');

        relatedPersons.push({
          _id: ben._id,
          academicaId: academicCheck?._id || null,
          numeroId: ben.numeroId,
          nombreCompleto,
          primerNombre: ben.primerNombre,
          segundoNombre: ben.segundoNombre,
          primerApellido: ben.primerApellido,
          segundoApellido: ben.segundoApellido,
          celular: ben.celular || ben.telefono || '',
          email: ben.email,
          fechaNacimiento: ben.fechaNacimiento,
          domicilio: ben.domicilio,
          ciudad: ben.ciudad,
          apoderado: ben.apoderado,
          apoderadoTelefono: ben.apoderadoTelefono,
          apoderadoMail: ben.apoderadoMail,
          estadoInactivo: ben.estadoInactivo || false,
          aprobacion: ben.aprobacion,
          nivel: ben.nivel,
          tipoCurso: ben.tipoCurso,
          salon: ben.salon,
          horarioCurso: ben.horarioCurso,
          campaign: ben.campaign,
          // Cupo del alumno en su salón: false = lo ocupa; true = lo liberó un admin.
          cupoLiberado: ben.cupoLiberado === true,
          // El OnHold también suelta el asiento: la ficha lo muestra en el badge.
          fechaOnHold: ben.fechaOnHold || null,
          // Última suspensión: dice si lo sacó un admin y con qué tipo de salida.
          // De ahí salen el badge de cupo y si se ofrece «Activar».
          suspenddata: ben.suspenddata || null,
          existeEnAcademica: !!academicCheck,
          _createdDate: ben._createdDate,
        });
      }
      console.log('✅ [PostgreSQL People] Found', relatedPersons.length, 'beneficiaries');
    } else if (parsedPerson?.tipoUsuario === 'BENEFICIARIO' && parsedPerson?.contrato) {
      // Get titular for this beneficiary
      const titular = await queryOne(
        `SELECT
          "_id",
          "numeroId",
          "primerNombre",
          "segundoNombre",
          "primerApellido",
          "segundoApellido",
          "celular",
          "telefono",
          "estadoInactivo",
          "aprobacion",
          "_createdDate"
        FROM "PEOPLE"
        WHERE "contrato" = $1
          AND "tipoUsuario" = 'TITULAR'
        LIMIT 1`,
        [parsedPerson.contrato]
      );

      if (titular) {
        const nombreCompleto = [
          titular.primerNombre,
          titular.segundoNombre,
          titular.primerApellido,
          titular.segundoApellido,
        ]
          .filter(Boolean)
          .join(' ');

        relatedPersons.push({
          _id: titular._id,
          numeroId: titular.numeroId,
          nombreCompleto,
          celular: titular.celular || titular.telefono || '',
          estadoInactivo: titular.estadoInactivo || false,
          aprobacion: titular.aprobacion,
          _createdDate: titular._createdDate,
          isTitular: true,
        });
        console.log('✅ [PostgreSQL People] Found titular:', nombreCompleto);
      }
    }
  } catch (error) {
    console.error('⚠️ [PostgreSQL People] Error fetching related persons:', error);
    // Don't fail the whole request, just return empty related persons
  }

  return successResponse({
    person: parsedPerson,
    financialData,
    relatedPersons,
  });
});

// Allowed fields for PATCH updates
const PEOPLE_UPDATE_FIELDS = [
  'primerNombre',
  'segundoNombre',
  'primerApellido',
  'segundoApellido',
  'email',
  'celular',
  'telefono',
  'fechaNacimiento',
  'domicilio',
  'ciudad',
  'apoderado',
  'apoderadoTelefono',
  'apoderadoMail',
  'nivel',
  'step',
  'nivelParalelo',
  'stepParalelo',
  'plataforma',
  'estadoInactivo',
  'estado',
  'aprobacion',
  'observaciones',
  'vigencia',
  'finalContrato',
  'inicioCurso',
  'gestorRecaudo',
];

/**
 * PATCH /api/postgres/people/[id]
 *
 * Update a person's data
 */
export const PATCH = handlerWithAuth(async (
  request: Request,
  { params }: { params: Record<string, string> },
  session
) => {
  const personId = params.id;
  const body = await request.json();

  console.log('🔄 [PostgreSQL People] Updating person:', personId);

  // ── Validación de plan (Tipo Plan en PEOPLE.plan) ──
  // Solo se aceptan: 'Contado', 'Credito', 'Colaborador', null o '' (limpiar).
  if (body.plan !== undefined && body.plan !== null && body.plan !== '') {
    const VALID_PLAN = ['Contado', 'Credito', 'Colaborador'];
    if (!VALID_PLAN.includes(String(body.plan).trim())) {
      throw new ValidationError(`plan debe ser uno de: ${VALID_PLAN.join(', ')}`);
    }
  }

  // Fetch current person before update (needed for old email to update USUARIOS_ROLES)
  const currentPerson = await queryOne<{
    email: string | null;
    numeroId: string | null;
    tipoUsuario: string | null;
    aprobacion: string | null;
    estado: string | null;
    contrato: string | null;
  }>(
    `SELECT * FROM "PEOPLE" WHERE "_id" = $1`,
    [personId]
  );
  if (!currentPerson) throw new NotFoundError('Person', personId);

  // ── Validación de cambio de aprobación ──
  // Una vez aprobado un contrato:
  //   - 'Contrato nulo' / 'Devuelto' / 'Rechazado' quedan BLOQUEADOS
  //     (esos estados sólo aplican pre-aprobación).
  //   - 'Pendiente' y 'Retractado' SÍ se permiten (con alerta en frontend).
  // Pre-aprobación cualquier transición es libre.
  // Vigencia: si cambia, debe cumplir la regla comercial (3–9 meses; 3 fijos en Módulo).
  // Antes este PATCH la aceptaba sin validar y se podía dejar un contrato en 1 mes.
  if (body.vigencia !== undefined && String(body.vigencia ?? '').trim() !== String((currentPerson as any).vigencia ?? '').trim()) {
    if (!vigenciaValida(body.vigencia, (currentPerson as any).modulo === true)) {
      throw new ValidationError(mensajeVigenciaInvalida((currentPerson as any).modulo === true));
    }
  }

  // ── Comentario del cambio de aprobación (lib/comentario-aprobacion) ──
  // Todo cambio manual a un estado distinto de Aprobado exige el motivo; queda en
  // APROBACION_AUDIT. `aprobacionMotivo` no es columna de PEOPLE: se saca del body.
  const aprobacionMotivo = String(body.aprobacionMotivo ?? '').trim();
  delete body.aprobacionMotivo;
  if (body.aprobacion !== undefined && (body.aprobacion || null) !== (currentPerson.aprobacion || null)
      && exigeComentarioEstado(body.aprobacion || null, currentPerson.tipoUsuario) && !comentarioValido(aprobacionMotivo)) {
    throw new ValidationError(mensajeComentarioEstado(body.aprobacion || null));
  }

  if (body.aprobacion && currentPerson.aprobacion === 'Aprobado') {
    const blockedPostApproval = ['Contrato nulo', 'Devuelto', 'Rechazado'];
    if (blockedPostApproval.includes(body.aprobacion)) {
      // Chequeos de contexto: estado operativo + beneficiarios académicos
      const estadoActual = currentPerson.estado ?? '';
      const reasons: string[] = [];
      if (estadoActual === 'On Hold')         reasons.push('está en OnHold');
      if (estadoActual === 'CON EXTENSION')   reasons.push('tiene una extensión activa');

      let benefAcademica = 0;
      if (currentPerson.contrato) {
        const benefRow = await queryOne<{ count: string }>(
          `SELECT COUNT(*)::text AS count
           FROM "ACADEMICA" a
           JOIN "PEOPLE" p ON ${fichaDePersonaSql('a', 'p')} AND p."tipoUsuario" = 'BENEFICIARIO'
           WHERE p."contrato" = $1`,
          [currentPerson.contrato]
        );
        benefAcademica = parseInt(benefRow?.count ?? '0', 10) || 0;
      }
      if (benefAcademica > 0) {
        reasons.push(`tiene ${benefAcademica} beneficiario(s) con registro académico creado`);
      }

      throw new ValidationError(
        `No se puede cambiar la aprobación a "${body.aprobacion}" después de aprobar el contrato. ` +
        `Estados "Contrato nulo", "Devuelto" y "Rechazado" sólo aplican antes de aprobar. ` +
        `Usa "Retractado" si necesitas anular post-aprobación.` +
        (reasons.length ? ` Además: el contrato ${reasons.join(' y ')}.` : '')
      );
    }
  }

  // Validate gestorRecaudo assignment:
  //   - Only allowed on TITULAR rows
  //   - Value must reference an existing USUARIOS_ROLES._id with rol IN
  //     ('RECAUDOS_ASESOR', 'RECAUDOS_JEFE') and activo=true.
  //   - null/empty clears the assignment (allowed).
  if (Object.prototype.hasOwnProperty.call(body, 'gestorRecaudo')) {
    if (currentPerson.tipoUsuario !== 'TITULAR') {
      throw new ValidationError('Solo se puede asignar gestor de recaudo a TITULARES');
    }
    const value = body.gestorRecaudo;
    if (value !== null && value !== '') {
      const user = await queryOne<{ rol: string; activo: boolean }>(
        `SELECT "rol", "activo" FROM "USUARIOS_ROLES" WHERE "_id" = $1`,
        [value]
      );
      if (!user) throw new ValidationError(`Usuario no encontrado: ${value}`);
      if (!user.activo) throw new ValidationError('El usuario seleccionado no está activo');
      if (!['RECAUDOS_ASESOR', 'RECAUDOS_JEFE'].includes(user.rol)) {
        throw new ValidationError(`Rol inválido para gestor de recaudo: ${user.rol}`);
      }
    } else {
      // Normalize empty string to null for clearing
      body.gestorRecaudo = null;
    }
  }

  // Auto-mapear aprobacion → estado operativo si el caller no envió estado
  // explícito. Aprobado=ACTIVA, Pendiente=PENDIENTE, Retractado=RETRACTADO,
  // Contrato nulo/Devuelto/Rechazado=ANULADO.
  if (body.aprobacion && body.estado === undefined) {
    const APROBACION_TO_ESTADO: Record<string, string> = {
      'Aprobado':       'ACTIVA',
      'Pendiente':      'PENDIENTE',
      'Retractado':     'RETRACTADO',
      'Contrato nulo':  'ANULADO',
      'Devuelto':       'ANULADO',
      'Rechazado':      'ANULADO',
    };
    const mapped = APROBACION_TO_ESTADO[body.aprobacion as string];
    if (mapped) body.estado = mapped;
  }

  // Columnas NOT NULL de PEOPLE: nunca escribir null (violaría la constraint). Un
  // nombre/apellido vacío ES válido (hay usuarios sin apellido cargado, con el nombre
  // completo en los campos de nombre) → se guarda como '' en vez de null. Algunas
  // vistas de edición mandan '' → null para "limpiar", lo que rompía estas columnas.
  for (const f of ['primerNombre', 'primerApellido']) {
    if (body[f] === null) body[f] = '';
  }

  // Los teléfonos se guardan en puros dígitos. Se normalizan aquí y no sólo en el
  // formulario porque este PATCH lo usan varias pantallas (ficha del titular, Lista
  // de Usuarios, edición del contrato) y basta que una se olvide para volver a meter
  // un "+56 9 ..." que después nadie encuentra.
  for (const campo of ['celular', 'telefono', 'apoderadoTelefono'] as const) {
    if (body[campo] !== undefined) body[campo] = normalizeTelefonoOrNull(body[campo]);
  }

  const built = buildDynamicUpdate('PEOPLE', body, PEOPLE_UPDATE_FIELDS);
  if (!built) throw new ValidationError('No valid fields to update');

  // Add person ID as last parameter
  built.values.push(personId);

  const result = await queryOne(built.query, built.values);
  if (!result) throw new NotFoundError('Person', personId);

  // ── Seguimiento del contrato ──
  // Aprobación: queda en APROBACION_AUDIT (quién, cuándo y de qué estado a cuál).
  if (body.aprobacion !== undefined && (body.aprobacion || null) !== (currentPerson.aprobacion || null)) {
    await registrarCambioAprobacion({
      personId, contrato: currentPerson.contrato, tipoUsuario: currentPerson.tipoUsuario, nombre: nombreDe(currentPerson),
      estadoAnterior: currentPerson.aprobacion, estadoNuevo: body.aprobacion || null, origen: 'FICHA_ESTADO_TITULAR',
      motivo: aprobacionMotivo || null, session,
    });
  }
  // Resto de los campos: edición de datos (con antes / después) y gestor de recaudo.
  {
    const sinSeguimiento = ['aprobacion', 'estado', 'estadoInactivo', 'gestorRecaudo', 'comentarios'];
    const cambios = diffCampos(currentPerson as any, Object.fromEntries(Object.entries(body).filter(([k]) => PEOPLE_UPDATE_FIELDS.includes(k as any) && !sinSeguimiento.includes(k))));
    if (Object.keys(cambios).length) {
      await registrarEventoContrato({
        personaId: personId, categoria: 'MATRICULA', accion: 'Datos editados',
        detalle: Object.keys(cambios).join(', '), datos: { cambios }, session,
      });
    }
    if (Object.prototype.hasOwnProperty.call(body, 'gestorRecaudo') && (body.gestorRecaudo || null) !== ((currentPerson as any).gestorRecaudo || null)) {
      await registrarEventoContrato({
        personaId: personId, categoria: 'RECAUDOS', accion: body.gestorRecaudo ? 'Gestor de recaudo asignado' : 'Gestor de recaudo quitado',
        datos: { cambios: { gestorRecaudo: { antes: (currentPerson as any).gestorRecaudo ?? null, despues: body.gestorRecaudo ?? null } } }, session,
      });
    }
  }

  // Parse JSONB fields
  const parsedPerson = parseJsonbFields(result, [
    'onHoldHistory',
    'extensionHistory',
  ]);

  // Sync email and celular to ACADEMICA and USUARIOS_ROLES
  const syncingEmail = body.email && body.email !== currentPerson.email;
  const syncingCelular = body.celular !== undefined;

  if ((syncingEmail || syncingCelular) && currentPerson.numeroId) {
    const academicaFields: string[] = [];
    const academicaValues: any[] = [];
    if (syncingEmail) { academicaFields.push(`"email" = $${academicaFields.length + 1}`); academicaValues.push(body.email); }
    if (syncingCelular) { academicaFields.push(`"celular" = $${academicaFields.length + 1}`); academicaValues.push(body.celular); }
    academicaValues.push(currentPerson.numeroId);
    await query(
      `UPDATE "ACADEMICA" SET ${academicaFields.join(', ')}, "_updatedDate" = NOW() WHERE "numeroId" = $${academicaValues.length}`,
      academicaValues
    );
    console.log('🔄 [PostgreSQL People] Synced to ACADEMICA');
  }

  // Sync email a USUARIOS_ROLES — por IDENTIDAD de la persona editada (Fase 2):
  // userLogin / numberid (= numeroId). NO por email viejo: los hermanos comparten
  // el email del apoderado y pisaría la cuenta de otro hijo (o de todos, ya sin
  // UNIQUE). El titular no tiene cuenta → no matchea (no-op).
  if (syncingEmail && (currentPerson.numeroId || (currentPerson as any).userLogin)) {
    await query(
      `UPDATE "USUARIOS_ROLES" SET "email" = $1, "_updatedDate" = NOW()
       WHERE ($3 <> '' AND "userLogin" = $3)
          OR ($2 <> '' AND REPLACE(REPLACE(REPLACE("numberid",'.',''),'-',''),' ','')
                = REPLACE(REPLACE(REPLACE($2,'.',''),'-',''),' ',''))`,
      [body.email, currentPerson.numeroId || '', (currentPerson as any).userLogin || '']
    );
    console.log('🔄 [PostgreSQL People] Synced email to USUARIOS_ROLES (by identity)');
  }

  // If estado changed to Contrato nulo / Devuelto / Rechazado → inactivate titular + beneficiaries
  const INACTIVE_STATES = ['Contrato nulo', 'Devuelto', 'Rechazado'];
  let beneficiariesInactivated = 0;

  if (body.aprobacion && INACTIVE_STATES.includes(body.aprobacion) && parsedPerson.contrato) {
    // Mark the titular as inactive
    await query(
      `UPDATE "PEOPLE" SET "estadoInactivo" = true, "_updatedDate" = NOW() WHERE "_id" = $1`,
      [personId]
    );
    parsedPerson.estadoInactivo = true;

    // Mark all beneficiaries of this contract as inactive
    const inactiveResult = await query(
      `UPDATE "PEOPLE"
       SET "estadoInactivo" = true, "_updatedDate" = NOW()
       WHERE "contrato" = $1 AND "tipoUsuario" = 'BENEFICIARIO'`,
      [parsedPerson.contrato]
    );
    beneficiariesInactivated = inactiveResult.rowCount || 0;

    console.log(`🔴 [PostgreSQL People] Estado "${body.aprobacion}": titular + ${beneficiariesInactivated} beneficiarios marcados como inactivos`);
  }

  console.log('✅ [PostgreSQL People] Person updated successfully');

  return successResponse({ person: parsedPerson, beneficiariesInactivated });
});

/**
 * DELETE /api/postgres/people/[id]
 *
 * Delete a BENEFICIARIO from PEOPLE (and their ACADEMICA record if exists).
 * Only BENEFICIARIO type persons can be deleted via this endpoint.
 */
export const DELETE = handlerWithAuth(async (
  _request: Request,
  { params }: { params: Record<string, string> }
) => {
  const personId = params.id;

  const person = await queryOne(
    `SELECT "_id", "numeroId", "tipoUsuario", "contrato" FROM "PEOPLE" WHERE "_id" = $1`,
    [personId]
  );

  if (!person) throw new NotFoundError('Person', personId);
  if (person.tipoUsuario !== 'BENEFICIARIO') {
    throw new ValidationError('Solo se pueden eliminar registros de tipo BENEFICIARIO');
  }

  // Los agendamientos cuelgan de ACADEMICA por su `_id`: si se borra el registro
  // académico sin borrarlos, quedan apuntando a un alumno que ya no existe.
  await query(
    `DELETE FROM "ACADEMICA_BOOKINGS" b
     USING "ACADEMICA" a
     WHERE (a."_id" = b."studentId" OR a."_id" = b."idEstudiante")
       AND a."numeroId" = $1
       -- Sólo la ficha de ESTE contrato (una por contrato).
       AND (a."peopleId" = $2 OR a."usuarioId" = $2 OR COALESCE(a."contrato", '') IN ('', $3))`,
    [person.numeroId, person._id, person.contrato || '']
  );

  // Delete from ACADEMICA if exists
  // Sólo la ficha de ESTE contrato: la de otro contrato del alumno es su historia.
  await query(`DELETE FROM "ACADEMICA" WHERE "numeroId" = $1 AND ${esFichaDeSql('$2', '$3')}`,
    [person.numeroId, person._id, person.contrato || '']);

  // Delete from PEOPLE
  await query(`DELETE FROM "PEOPLE" WHERE "_id" = $1`, [personId]);

  console.log('✅ [PostgreSQL People] Beneficiario deleted:', personId);

  return successResponse({ deleted: true, personId });
});
