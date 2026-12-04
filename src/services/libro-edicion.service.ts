import 'server-only';
import { query, queryOne, queryMany, enTransaccion } from '@/lib/postgres';
import { NotFoundError, ValidationError } from '@/lib/errors';
import { normalizeTelefonoOrNull } from '@/lib/telefono-normalize';
import { registrarEventoContrato, diffCampos } from '@/lib/contrato-eventos';

/**
 * Botón "Editar datos" del detalle del Libro de Producción.
 *
 * Corrige nombres y datos de contacto del contrato: titular (nombres, teléfono,
 * correo, dirección, ciudad, observaciones, referencias) y cada beneficiario
 * (nombres, teléfono, correo). Exige motivo y deja la traza en el Seguimiento.
 * Los de cada beneficiario se replican en su ACADEMICA y en su cuenta de acceso.
 *
 * Fuera de alcance, a propósito:
 *  - Cédula, país y N.º de contrato: son llaves (enlazan PEOPLE/ACADEMICA/login,
 *    numeración y plantilla del contrato).
 *  - Plan y pago de inscripción: tienen su propio flujo auditado (InfoFinanciera
 *    en el detalle del contrato; Recaudos › Gestión › Ajustes).
 *  - Escala comercial: botón "Ajuste Escala".
 */

const NOMBRES = ['primerNombre', 'segundoNombre', 'primerApellido', 'segundoApellido'] as const;
const CAMPOS_TITULAR = [
  ...NOMBRES, 'celular', 'email', 'domicilio', 'ciudad', 'observacionesContrato',
  'referenciaUno', 'telefonoRefUno', 'parentezcoRefUno',
  'referenciaDos', 'telefonoRefDos', 'parentezcoRefDos',
] as const;
const CAMPOS_BENEF = [...NOMBRES, 'celular', 'email'] as const;
const TELEFONOS = new Set(['celular', 'telefonoRefUno', 'telefonoRefDos']);
/** NOT NULL en PEOPLE: vacío se guarda como '' (hay personas sin apellido cargado). */
const NO_NULOS = new Set(['primerNombre', 'primerApellido']);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type Campos = Partial<Record<(typeof CAMPOS_TITULAR)[number], string | null>>;
export interface EdicionLibroInput {
  titular?: Campos;
  beneficiarios?: ({ id: string } & Partial<Record<(typeof CAMPOS_BENEF)[number], string | null>>)[];
  motivo?: string;
}

/** Valores actuales para precargar el formulario (el registro del libro sólo trae el nombre armado). */
export async function datosEditablesLibro(titularId: string) {
  const t = await queryOne<any>(`SELECT * FROM "PEOPLE" WHERE "_id" = $1`, [titularId]);
  if (!t || t.tipoUsuario !== 'TITULAR') throw new NotFoundError('Titular', titularId);
  const pick = (p: any, campos: readonly string[]) => Object.fromEntries(campos.map(k => [k, p[k] ?? '']));
  const bs = t.contrato
    ? await queryMany<any>(`SELECT * FROM "PEOPLE" WHERE "contrato" = $1 AND "tipoUsuario" = 'BENEFICIARIO' ORDER BY "_createdDate"`, [t.contrato])
    : [];
  return {
    titular: pick(t, CAMPOS_TITULAR),
    beneficiarios: bs.map(b => ({ id: b._id, ...pick(b, CAMPOS_BENEF) })),
  };
}

function limpiar(campos: readonly string[], src: Record<string, any> | undefined, quien: string) {
  const out: Record<string, string | null> = {};
  for (const k of campos) {
    if (!src || src[k] === undefined) continue;
    let v: string | null = src[k] == null ? null : String(src[k]).trim();
    if (v === '') v = null;
    if (NO_NULOS.has(k) && v === null) v = '';
    if (k === 'primerNombre' && !v) throw new ValidationError(`Falta el primer nombre (${quien})`);
    if (v && TELEFONOS.has(k)) v = normalizeTelefonoOrNull(v);
    if (k === 'email' && v) {
      v = v.toLowerCase();
      if (!EMAIL_RE.test(v)) throw new ValidationError(`El correo (${quien}) no es válido: ${v}`);
    }
    if (k === 'observacionesContrato' && v && v.length > 2000) throw new ValidationError('Las observaciones no pueden pasar de 2.000 caracteres');
    out[k] = v;
  }
  return out;
}

/** Aplica los cambios en PEOPLE y sincroniza correo/celular con la ficha académica y el acceso. */
async function aplicar(persona: any, cambios: Record<string, string | null>, sincronizar: boolean) {
  const cols = Object.keys(cambios);
  if (!cols.length) return;
  const sets = cols.map((c, i) => `"${c}" = $${i + 1}`);
  await query(`UPDATE "PEOPLE" SET ${sets.join(', ')}, "_updatedDate" = NOW() WHERE "_id" = $${cols.length + 1}`,
    [...cols.map(c => cambios[c]), persona._id]);
  // La ficha académica y el acceso son del BENEFICIARIO: el titular no tiene los suyos y,
  // si además es su propio beneficiario, comparte documento con esa fila, que es la que manda.
  if (!sincronizar) return;

  // Igual que el PATCH de la ficha: ACADEMICA por documento, login por IDENTIDAD
  // (userLogin / numberid), nunca por correo: los hermanos comparten el del apoderado.
  const ac: string[] = []; const av: any[] = [];
  if ('email' in cambios && cambios.email) { ac.push(`"email" = $${ac.length + 1}`); av.push(cambios.email); }
  if ('celular' in cambios) { ac.push(`"celular" = $${ac.length + 1}`); av.push(cambios.celular); }
  for (const n of NOMBRES) if (n in cambios) { ac.push(`"${n}" = $${ac.length + 1}`); av.push(cambios[n] ?? (NO_NULOS.has(n) ? '' : null)); }
  if (ac.length && persona.numeroId) {
    av.push(persona.numeroId);
    await query(`UPDATE "ACADEMICA" SET ${ac.join(', ')}, "_updatedDate" = NOW() WHERE "numeroId" = $${av.length}`, av);
  }

  // Cuenta de acceso del alumno (sólo rol ESTUDIANTE: un titular puede ser del personal).
  const ur: string[] = []; const uv: any[] = [];
  if ('email' in cambios && cambios.email) { ur.push(`"email" = $${ur.length + 1}`); uv.push(cambios.email); }
  if (NOMBRES.some(n => n in cambios)) {
    const v = (k: string) => (k in cambios ? cambios[k] : persona[k]) || '';
    ur.push(`"nombre" = $${ur.length + 1}`); uv.push([v('primerNombre'), v('segundoNombre')].filter(Boolean).join(' '));
    ur.push(`"apellido" = $${ur.length + 1}`); uv.push([v('primerApellido'), v('segundoApellido')].filter(Boolean).join(' '));
  }
  if (ur.length && (persona.numeroId || persona.userLogin)) {
    const i = uv.length;
    await query(
      `UPDATE "USUARIOS_ROLES" SET ${ur.join(', ')}, "_updatedDate" = NOW()
       WHERE "rol" = 'ESTUDIANTE' AND (($${i + 2} <> '' AND "userLogin" = $${i + 2})
          OR ($${i + 1} <> '' AND REPLACE(REPLACE(REPLACE("numberid",'.',''),'-',''),' ','')
                = REPLACE(REPLACE(REPLACE($${i + 1},'.',''),'-',''),' ','')))`,
      [...uv, persona.numeroId || '', persona.userLogin || '']);
  }
}

export async function editarDatosLibro(titularId: string, input: EdicionLibroInput, session: any) {
  const motivo = String(input?.motivo || '').trim();
  if (motivo.length < 10) throw new ValidationError('Escribe el motivo del cambio (mínimo 10 caracteres)');

  const titular = await queryOne<any>(`SELECT * FROM "PEOPLE" WHERE "_id" = $1`, [titularId]);
  if (!titular || titular.tipoUsuario !== 'TITULAR') throw new NotFoundError('Titular', titularId);

  const nuevoTit = limpiar(CAMPOS_TITULAR, input?.titular, 'titular');
  const cambiosTit = diffCampos(titular, nuevoTit);
  const aplicarTit = Object.fromEntries(Object.keys(cambiosTit).map(k => [k, nuevoTit[k]]));

  const benefs = titular.contrato
    ? await queryMany<any>(`SELECT * FROM "PEOPLE" WHERE "contrato" = $1 AND "tipoUsuario" = 'BENEFICIARIO'`, [titular.contrato])
    : [];
  const porId = new Map(benefs.map(b => [b._id, b]));
  const cambiosBen: { persona: any; aplicar: Record<string, string | null>; diff: Record<string, any> }[] = [];
  for (const b of input?.beneficiarios || []) {
    const persona = porId.get(b?.id);
    if (!persona) throw new ValidationError('Uno de los beneficiarios no pertenece a este contrato');
    const nombre = [persona.primerNombre, persona.primerApellido].filter(Boolean).join(' ');
    const nuevo = limpiar(CAMPOS_BENEF, b as any, nombre || 'un beneficiario');
    const diff = diffCampos(persona, nuevo);
    if (Object.keys(diff).length) cambiosBen.push({ persona, aplicar: Object.fromEntries(Object.keys(diff).map(k => [k, nuevo[k]])), diff });
  }

  if (!Object.keys(cambiosTit).length && !cambiosBen.length) throw new ValidationError('No hay cambios que guardar');

  await enTransaccion(async () => {
    await aplicar(titular, aplicarTit, false);
    for (const c of cambiosBen) await aplicar(c.persona, c.aplicar, true);
  });

  // Seguimiento (best-effort, fuera de la transacción).
  if (Object.keys(cambiosTit).length) {
    await registrarEventoContrato({ personaId: titular._id, categoria: 'MATRICULA', accion: 'Datos editados (Libro de Producción)',
      detalle: motivo, datos: { cambios: cambiosTit, motivo }, session });
  }
  for (const c of cambiosBen) {
    await registrarEventoContrato({ personaId: c.persona._id, categoria: 'MATRICULA', accion: 'Datos editados (Libro de Producción)',
      detalle: motivo, datos: { cambios: c.diff, motivo }, session });
  }

  return { titular: Object.keys(cambiosTit), beneficiarios: cambiosBen.length };
}
