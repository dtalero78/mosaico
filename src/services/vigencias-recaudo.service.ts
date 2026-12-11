/**
 * Recaudos › Vigencias: períodos de cobro y extensiones por gestor.
 * Reglas de fechas en src/lib/vigencias-recaudo.ts.
 */
import 'server-only';
import crypto from 'crypto';
import { query, queryMany, queryOne, enTransaccion } from '@/lib/postgres';
import { ValidationError, NotFoundError } from '@/lib/errors';
import {
  REGLA_INICIAL, armarVigencia, sumarDias, validarFechas, validarRegla,
  type ReglaVigencia, type VigenciaRecaudo,
} from '@/lib/vigencias-recaudo';

const CLAVE_REGLA = 'recaudo_vigencia_regla';

export interface ExtensionGestor {
  _id: string;
  vigenciaId: string;
  gestorId: string;
  gestorNombre: string | null;
  ultimoDia: string;
  motivo: string | null;
  creadoPor: string | null;
}
export interface VigenciaConExtensiones extends VigenciaRecaudo { extensiones: ExtensionGestor[] }

export async function getRegla(): Promise<ReglaVigencia> {
  const row = await queryOne<{ value: string }>(`SELECT "value" FROM "APP_CONFIG" WHERE "key" = $1`, [CLAVE_REGLA]);
  if (!row?.value) return REGLA_INICIAL;
  try {
    const r = { ...REGLA_INICIAL, ...JSON.parse(row.value) } as ReglaVigencia;
    return validarRegla(r) ? REGLA_INICIAL : r;
  } catch { return REGLA_INICIAL; }
}

export async function setRegla(r: ReglaVigencia, actor: string) {
  const error = validarRegla(r);
  if (error) throw new ValidationError(error);
  await query(
    `INSERT INTO "APP_CONFIG" ("key","value","updatedBy","_updatedDate") VALUES ($1,$2,$3,NOW())
     ON CONFLICT ("key") DO UPDATE SET "value"=EXCLUDED."value","updatedBy"=EXCLUDED."updatedBy","_updatedDate"=NOW()`,
    [CLAVE_REGLA, JSON.stringify(r), actor],
  );
  return r;
}

const COLS = `v."_id", v."anio", v."mes", v."primerDia", v."ultimoDia", v."opcionalDesde"`;

export async function listarVigencias(anio?: number | null): Promise<VigenciaConExtensiones[]> {
  const vigs = await queryMany<VigenciaRecaudo>(
    `SELECT ${COLS} FROM "VIGENCIAS_RECAUDO" v ${anio ? 'WHERE v."anio" = $1' : ''} ORDER BY v."anio" DESC, v."mes" DESC`,
    anio ? [anio] : [],
  );
  if (!vigs.length) return [];
  const ext = await queryMany<ExtensionGestor>(
    `SELECT e."_id", e."vigenciaId", e."gestorId", e."ultimoDia", e."motivo", e."creadoPor",
            NULLIF(TRIM(CONCAT_WS(' ', u."nombre", u."apellido")), '') AS "gestorNombre"
       FROM "VIGENCIAS_RECAUDO_EXTENSIONES" e LEFT JOIN "USUARIOS_ROLES" u ON u."_id" = e."gestorId"
      WHERE e."vigenciaId" = ANY($1::text[]) ORDER BY "gestorNombre"`,
    [vigs.map(v => v._id)],
  );
  return vigs.map(v => ({ ...v, extensiones: ext.filter(e => e.vigenciaId === v._id) }));
}

export async function getVigencia(id: string): Promise<VigenciaConExtensiones> {
  const [v] = (await listarVigencias()).filter(x => x._id === id);
  if (!v) throw new NotFoundError('Vigencia', id);
  return v;
}

/** Vigencia que contiene el día de hoy (fecha de Chile); si no hay, la más reciente ya empezada. */
export async function vigenciaActual(hoy: string): Promise<VigenciaRecaudo | null> {
  return (await queryOne<VigenciaRecaudo>(
    `SELECT ${COLS} FROM "VIGENCIAS_RECAUDO" v WHERE v."primerDia" <= $1::date ORDER BY v."primerDia" DESC LIMIT 1`, [hoy]));
}

/** Crea las vigencias que falten de un año (no toca las que ya existen, aunque estén editadas). */
export async function generarAnio(anio: number, actor: string): Promise<{ creadas: number; existentes: number }> {
  if (!Number.isInteger(anio) || anio < 2020 || anio > 2100) throw new ValidationError('Año inválido.');
  const regla = await getRegla();
  let creadas = 0;
  await enTransaccion(async () => {
    for (let mes = 1; mes <= 12; mes++) {
      const v = armarVigencia(anio, mes, regla);
      const r = await query(
        `INSERT INTO "VIGENCIAS_RECAUDO" ("_id","anio","mes","primerDia","ultimoDia","opcionalDesde","creadoPor")
         VALUES ($1,$2,$3,$4::date,$5::date,$6::date,$7) ON CONFLICT ("anio","mes") DO NOTHING`,
        [`vgr_${crypto.randomUUID()}`, anio, mes, v.primerDia, v.ultimoDia, v.opcionalDesde, actor]);
      creadas += r.rowCount ?? 0;
    }
  });
  return { creadas, existentes: 12 - creadas };
}

/**
 * Edita las fechas de una vigencia. Sin huecos ni solapes: si cambia el último día,
 * la siguiente empieza al día siguiente; si cambia el primero, la anterior termina el día antes.
 */
export async function editarVigencia(id: string, f: { primerDia: string; ultimoDia: string; opcionalDesde: string }) {
  const error = validarFechas(f);
  if (error) throw new ValidationError(error);
  return enTransaccion(async () => {
    const actual = await queryOne<VigenciaRecaudo>(`SELECT ${COLS} FROM "VIGENCIAS_RECAUDO" v WHERE v."_id" = $1 FOR UPDATE`, [id]);
    if (!actual) throw new NotFoundError('Vigencia', id);
    const mesSig = actual.mes === 12 ? { anio: actual.anio + 1, mes: 1 } : { anio: actual.anio, mes: actual.mes + 1 };
    const mesAnt = actual.mes === 1 ? { anio: actual.anio - 1, mes: 12 } : { anio: actual.anio, mes: actual.mes - 1 };
    const sig = await queryOne<VigenciaRecaudo>(`SELECT ${COLS} FROM "VIGENCIAS_RECAUDO" v WHERE v."anio"=$1 AND v."mes"=$2 FOR UPDATE`, [mesSig.anio, mesSig.mes]);
    const ant = await queryOne<VigenciaRecaudo>(`SELECT ${COLS} FROM "VIGENCIAS_RECAUDO" v WHERE v."anio"=$1 AND v."mes"=$2 FOR UPDATE`, [mesAnt.anio, mesAnt.mes]);

    if (ant && f.primerDia <= ant.primerDia) throw new ValidationError(`El primer día debe ser posterior al de ${ant.primerDia}.`);
    if (sig && f.ultimoDia >= sig.ultimoDia) throw new ValidationError(`El último día debe ser anterior al de la vigencia siguiente (${sig.ultimoDia}).`);

    await query(
      `UPDATE "VIGENCIAS_RECAUDO" SET "primerDia"=$2::date,"ultimoDia"=$3::date,"opcionalDesde"=$4::date,"_updatedDate"=NOW() WHERE "_id"=$1`,
      [id, f.primerDia, f.ultimoDia, f.opcionalDesde]);
    if (sig && f.ultimoDia !== sumarDias(sig.primerDia, -1)) {
      const nuevoPrimero = sumarDias(f.ultimoDia, 1);
      if (nuevoPrimero > sig.ultimoDia) throw new ValidationError('La vigencia siguiente quedaría sin días.');
      await query(`UPDATE "VIGENCIAS_RECAUDO" SET "primerDia"=$2::date, "opcionalDesde"=GREATEST("opcionalDesde",$2::date),"_updatedDate"=NOW() WHERE "_id"=$1`, [sig._id, nuevoPrimero]);
    }
    if (ant && f.primerDia !== sumarDias(ant.ultimoDia, 1)) {
      const nuevoUltimo = sumarDias(f.primerDia, -1);
      await query(`UPDATE "VIGENCIAS_RECAUDO" SET "ultimoDia"=$2::date, "opcionalDesde"=LEAST("opcionalDesde",$2::date),"_updatedDate"=NOW() WHERE "_id"=$1`, [ant._id, nuevoUltimo]);
    }
    return getVigencia(id);
  });
}

/** Amplía el último día de cobro de uno o varios gestores en una vigencia (todo o nada). */
export async function guardarExtension(vigenciaId: string, gestorIds: string[], ultimoDia: string, motivo: string, actor: string) {
  const ids = Array.from(new Set(gestorIds.filter(Boolean)));
  if (!ids.length) throw new ValidationError('Elige al menos un gestor.');
  const v = await getVigencia(vigenciaId);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ultimoDia || '')) throw new ValidationError('Indica la fecha hasta la que se extiende.');
  if (ultimoDia <= v.ultimoDia) throw new ValidationError(`La extensión debe ser posterior al último día de la vigencia (${v.ultimoDia}).`);
  if ((Date.parse(ultimoDia) - Date.parse(v.ultimoDia)) / 86_400_000 > 60) throw new ValidationError('La extensión no puede pasar de 60 días.');
  const m = String(motivo || '').trim();
  if (m.length < 5) throw new ValidationError('Escribe el motivo de la extensión.');
  const validos = await queryMany<{ _id: string }>(
    `SELECT "_id" FROM "USUARIOS_ROLES" WHERE "_id" = ANY($1::text[]) AND "rol" IN ('RECAUDOS_JEFE','RECAUDOS_ASESOR') AND "activo" = true`, [ids]);
  if (validos.length !== ids.length) throw new ValidationError('Alguno de los usuarios elegidos no es un gestor de Recaudos activo.');
  await enTransaccion(async () => {
    for (const gestorId of ids) {
      await query(
        `INSERT INTO "VIGENCIAS_RECAUDO_EXTENSIONES" ("_id","vigenciaId","gestorId","ultimoDia","motivo","creadoPor")
         VALUES ($1,$2,$3,$4::date,$5,$6)
         ON CONFLICT ("vigenciaId","gestorId") DO UPDATE SET "ultimoDia"=EXCLUDED."ultimoDia","motivo"=EXCLUDED."motivo","creadoPor"=EXCLUDED."creadoPor"`,
        [`vge_${crypto.randomUUID()}`, vigenciaId, gestorId, ultimoDia, m, actor]);
    }
  });
  return getVigencia(vigenciaId);
}

export async function quitarExtension(vigenciaId: string, gestorId: string) {
  await query(`DELETE FROM "VIGENCIAS_RECAUDO_EXTENSIONES" WHERE "vigenciaId"=$1 AND "gestorId"=$2`, [vigenciaId, gestorId]);
  return getVigencia(vigenciaId);
}

/** Gestores de Recaudos activos (para elegir a quién extender). */
export async function gestoresActivos(): Promise<{ _id: string; nombre: string }[]> {
  return queryMany(
    `SELECT "_id", COALESCE(NULLIF(TRIM(CONCAT_WS(' ', "nombre", "apellido")), ''), "email") AS "nombre"
       FROM "USUARIOS_ROLES" WHERE "rol" IN ('RECAUDOS_JEFE','RECAUDOS_ASESOR') AND "activo" = true ORDER BY 2`);
}
