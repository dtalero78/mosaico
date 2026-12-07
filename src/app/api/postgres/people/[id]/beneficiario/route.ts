import 'server-only';
import { handlerWithAuth, successResponse } from '@/lib/api-helpers';
import { requirePermission } from '@/lib/api-permissions';
import { PersonPermission } from '@/types/permissions';
import { query, queryOne, transaction } from '@/lib/postgres';
import { NotFoundError, ValidationError } from '@/lib/errors';
import { assertPuedeInscribirBeneficiario } from '@/services/inscripcion-beneficiario.service';
import { resolverCurso } from '@/services/curso-resolver.service';
import { registrarEventoContrato } from '@/lib/contrato-eventos';
import {
  insertBeneficiarioTx,
  incrementarCupoCurso,
  type BeneficiarioInput,
} from '@/services/contract-creation.service';
import { esFichaDeSql } from '@/lib/ficha-academica';

/**
 * POST /api/postgres/people/[id]/beneficiario
 *
 * Agrega un beneficiario a un contrato YA existente (desde /person/[id] ›
 * Administración). `id` = _id del TITULAR.
 *
 * Reusa `insertBeneficiarioTx` — el mismo código con el que nacen los
 * beneficiarios en Crear Contrato — así que el nuevo queda idéntico a sus
 * hermanos: PEOPLE con su curso real, ACADEMICA en el puente WELCOME y
 * USUARIOS_ROLES con su userLogin (login bloqueado hasta el cron). Después se
 * descuenta el cupo del curso.
 *
 * Nace `estadoInactivo=true` / `aprobacion=NULL`, igual que en Crear Contrato:
 * es la aprobación la que genera los bookings y lo activa.
 */
export const POST = handlerWithAuth(async (request, { params }, session) => {
  await requirePermission(session, PersonPermission.AGREGAR_BENEFICIARIO);

  const titularId = params.id;
  const body = await request.json();

  const titular = await queryOne<any>(
    `SELECT "_id", "tipoUsuario", "contrato", "plataforma", "vigencia", "finalContrato"::text AS "finalContrato",
            "gestionContratoListo", "aprobacion"
     FROM "PEOPLE" WHERE "_id" = $1`,
    [titularId]
  );
  if (!titular) throw new NotFoundError('Person', titularId);
  if (titular.tipoUsuario !== 'TITULAR') {
    throw new ValidationError('Solo se pueden agregar beneficiarios a un TITULAR');
  }
  if (!titular.contrato) {
    throw new ValidationError('El titular no tiene número de contrato');
  }

  // Obligatorios: identidad + curso (sin curso no hay salón, ni bookings al aprobar).
  const required: Array<[string, any]> = [
    ['primerNombre', body.primerNombre],
    ['primerApellido', body.primerApellido],
    ['numeroId', body.numeroId],
    ['email', body.email],
    ['campaign', body.campaign],
    ['tipoCurso', body.tipoCurso],
    ['horarioCurso', body.horarioCurso],
  ];
  const faltantes = required.filter(([, v]) => !v || String(v).trim() === '').map(([k]) => k);
  if (faltantes.length) {
    throw new ValidationError(`Campos requeridos: ${faltantes.join(', ')}`);
  }

  // Regla de inscripción: una persona sólo puede ser beneficiario de UN contrato.
  // Antes se rechazaba CUALQUIER numeroId que ya existiera en PEOPLE, lo que
  // bloqueaba al titular que se inscribe en su PROPIO contrato después de la
  // aprobación — que es justo lo que la regla permite.
  await assertPuedeInscribirBeneficiario(body.numeroId, titular.contrato);

  // El curso debe existir en la campaña y estar activo.
  const curso = await resolverCurso<any>({ query }, {
    campaign: body.campaign, tipoCurso: body.tipoCurso, horarioCurso: body.horarioCurso, salon: body.salon,
  }, { soloActivo: true, columnas: '"salon"' });
  if (!curso) {
    throw new ValidationError(`El curso ${body.tipoCurso} ${body.horarioCurso} no existe en la campaña ${body.campaign}`);
  }
  // El beneficiario ocupa cupo desde ya SÓLO si el contrato al que se suma ya
  // está cerrado (listo o aprobado). Si el contrato sigue en gestión comercial,
  // su curso es provisional como el de sus hermanos y el cupo se toma cuando se
  // deje listo — y ahí se valida para todos juntos.
  //
  // El cupo NO se comprueba aquí: lo hace `insertBeneficiarioTx` dentro de la
  // transacción y con el salón bloqueado. Validarlo antes, fuera, dejaba una
  // ventana en la que otro podía llevarse el asiento entre la comprobación y el
  // alta.
  const contratoCerrado = titular.gestionContratoListo === true
    || ['aprobado', 'aprobada'].includes(String(titular.aprobacion || '').trim().toLowerCase());

  const b: BeneficiarioInput = {
    primerNombre: body.primerNombre,
    segundoNombre: body.segundoNombre || null,
    primerApellido: body.primerApellido,
    segundoApellido: body.segundoApellido || null,
    numeroId: body.numeroId,
    fechaNacimiento: body.fechaNacimiento || null,
    email: body.email,
    celular: body.celular || null,
    domicilio: body.domicilio || null,
    ciudad: body.ciudad || null,
    campaign: body.campaign,
    tipoCurso: body.tipoCurso,
    horarioCurso: body.horarioCurso,
    salon: curso.salon ?? body.salon ?? null,
    apoderado: body.apoderado || null,
    apoderadoTelefono: body.apoderadoTelefono || null,
    apoderadoMail: body.apoderadoMail || null,
    userLogin: body.userLogin || null,
  };

  const person = await transaction(async (client) =>
    insertBeneficiarioTx(client, {
      b,
      titularId,
      contrato: titular.contrato,
      plataforma: titular.plataforma || null,
      vigencia: titular.vigencia || null,
      finalContrato: titular.finalContrato || null,
      confirmarCupo: contratoCerrado,
      confirmadoPor: (session?.user as any)?.email || 'alta-beneficiario',
    })
  );

  await incrementarCupoCurso(b.campaign, b.tipoCurso, b.horarioCurso, b.salon);

  // ACADEMICA creada por insertBeneficiarioTx — la devolvemos para que la tarjeta
  // no aparezca como "SIN REGISTRO ACADÉMICO" hasta recargar la página.
  const academica = await queryOne<any>(
    `SELECT "_id" FROM "ACADEMICA" WHERE "numeroId" = $1 AND ${esFichaDeSql('$2', '$3')} LIMIT 1`,
    [b.numeroId, (person as any)?._id || '', titular.contrato || '']
  );

  await registrarEventoContrato({
    personaId: person._id, categoria: 'BENEFICIARIOS', accion: 'Beneficiario agregado',
    detalle: [`Documento ${b.numeroId || '—'}`, curso.campaign, curso.tipoCurso, curso.salon && `Salón ${curso.salon}`].filter(Boolean).join(' · '), session,
  });

  return successResponse({
    message: 'Beneficiario creado exitosamente',
    person,
    // userLogin definitivo (insertBeneficiarioTx pudo regenerarlo por colisión).
    userLogin: person.userLogin || null,
    academicaId: academica?._id || null,
    salon: curso.salon || null,
  });
});
