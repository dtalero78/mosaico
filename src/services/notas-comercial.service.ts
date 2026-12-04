import 'server-only';
import { queryMany, queryOne } from '@/lib/postgres';
import { NotFoundError, ValidationError } from '@/lib/errors';
import { registrarEventoContrato } from '@/lib/contrato-eventos';

/**
 * Notas Comercial del contrato: notas inmutables (CONTRATO_EVENTOS, categoria NOTA_COMERCIAL)
 * con quién y cuándo. Hoy las escribe Aprobación; se muestran en el Libro de Producción
 * (última nota + contador) y completas en la ficha. Permisos PERSON.INFO.NOTA_COMERCIAL_VER / _AGREGAR.
 */

export interface NotaComercial {
  id: string; fecha: string; texto: string; usuario: string | null; usuarioEmail: string | null;
}
export interface ResumenNotas { total: number; ultima: NotaComercial | null }

const mapNota = (r: any): NotaComercial => ({
  id: r._id, fecha: new Date(r._createdDate).toISOString(), texto: r.detalle || '',
  usuario: r.usuarioNombre || r.usuarioEmail || null, usuarioEmail: r.usuarioEmail || null,
});

async function titularYContrato(id: string) {
  const b = await queryOne<any>(`SELECT "_id","titularId","contrato","tipoUsuario" FROM "PEOPLE" WHERE "_id" = $1`, [id]);
  if (!b) throw new NotFoundError('Persona', id);
  return { titularId: b.tipoUsuario === 'TITULAR' ? b._id : (b.titularId || b._id), contrato: b.contrato as string | null };
}

/** Todas las notas del contrato de `id` (titular o beneficiario), de la más reciente a la más antigua. */
export async function listarNotas(id: string): Promise<{ contrato: string | null; titularId: string; notas: NotaComercial[] }> {
  const { titularId, contrato } = await titularYContrato(id);
  const rows = await queryMany<any>(
    `SELECT "_id","detalle","usuarioNombre","usuarioEmail","_createdDate" FROM "CONTRATO_EVENTOS"
      WHERE "categoria" = 'NOTA_COMERCIAL' AND (($1::text IS NOT NULL AND "contrato" = $1) OR "titularId" = $2)
      ORDER BY "_createdDate" DESC`, [contrato, titularId]).catch(() => [] as any[]);
  return { contrato, titularId, notas: rows.map(mapNota) };
}

export async function agregarNota(id: string, texto: any, session: any): Promise<void> {
  const t = String(texto ?? '').trim();
  if (t.length < 3) throw new ValidationError('Escribe la nota (mínimo 3 caracteres).');
  if (t.length > 2000) throw new ValidationError('La nota no puede pasar de 2.000 caracteres.');
  const { titularId } = await titularYContrato(id);
  await registrarEventoContrato({ personaId: titularId, categoria: 'NOTA_COMERCIAL', accion: 'Nota Comercial', detalle: t, session, estricto: true });
}

/** Resumen por contrato (última nota + total) para la columna del Libro de Producción. */
export async function resumenNotasPorContrato(contratos: string[]): Promise<Map<string, ResumenNotas>> {
  const out = new Map<string, ResumenNotas>();
  if (!contratos.length) return out;
  const rows = await queryMany<any>(
    `SELECT "_id","contrato","detalle","usuarioNombre","usuarioEmail","_createdDate",
            COUNT(*) OVER (PARTITION BY "contrato") AS total,
            ROW_NUMBER() OVER (PARTITION BY "contrato" ORDER BY "_createdDate" DESC) AS rn
       FROM "CONTRATO_EVENTOS"
      WHERE "categoria" = 'NOTA_COMERCIAL' AND "contrato" = ANY($1)`, [contratos]).catch(() => [] as any[]);
  for (const r of rows) if (Number(r.rn) === 1) out.set(r.contrato, { total: Number(r.total), ultima: mapNota(r) });
  return out;
}
