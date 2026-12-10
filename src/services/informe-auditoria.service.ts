/**
 * Recaudos › Informes › Gestión y auditoría: todos los pagos con quién los
 * registró y verificó, sus alertas, y los pagos eliminados (PAGOS_BITACORA).
 */
import 'server-only';
import { queryMany } from '@/lib/postgres';
import { buildPlataformaWhereSql } from '@/lib/recaudos-scope';
import { conceptoDe, esVerificacionAutomatica, type Concepto } from '@/lib/informe-recaudo';
import { alertasDe, claveReferencia, type Alerta } from '@/lib/informe-auditoria';
import { alcanceInformes, type SesionInforme } from '@/services/informes-recaudos-alcance';

export interface PagoAuditado {
  id: string;
  idPeople: string;
  titular: string;
  contrato: string | null;
  plataforma: string | null;
  filial: string | null;
  gestor: string | null;
  fechaPago: string | null;
  creado: string | null;
  registradoPor: string | null;
  validado: boolean;
  fechaValidacion: string | null;
  validadoPor: string | null;
  automatica: boolean;
  numCuota: number | null;
  concepto: Concepto;
  monto: number;
  medioPago: string | null;
  referencia: string | null;
  factura: string | null;
  comprobantes: number;
  ajustes: number;
  ediciones: number;
  alertas: Alerta[];
}

export interface PagoEliminado {
  id: string;
  idPeople: string | null;
  titular: string;
  contrato: string | null;
  gestor: string | null;
  fechaPago: string | null;
  numCuota: number | null;
  monto: number;
  estabaVerificado: boolean;
  motivo: string | null;
  eliminadoPor: string | null;
  eliminadoEn: string;
}

export async function informeAuditoria(session: SesionInforme, rango: { desde: string | null; hasta: string | null }) {
  const { soloPropios, gestorId, scope } = await alcanceInformes(session);

  const params: any[] = [];
  const conds = [`COALESCE(p."contrato",'') NOT LIKE 'PRB-%'`];
  if (soloPropios) {
    params.push(gestorId);
    conds.push(`pt."gestorRecaudo" = $${params.length}`, `pt."numCuota" IS DISTINCT FROM 0`);
  }
  const sc = buildPlataformaWhereSql(scope, 'p."plataforma"', params.length + 1);
  if (sc.sql) { conds.push(sc.sql.replace(/^\s*AND\s+/, '')); params.push(...sc.params); }

  const [rows, ajustes, ediciones, borrados] = await Promise.all([
    queryMany<any>(
      `SELECT pt."_id", pt."idPeople", pt."fechaPago", pt."_createdDate", pt."createdBy", pt."validado",
              pt."fechaValidacion", pt."validadoPor", pt."numCuota", pt."valorPagado", pt."medioPago",
              pt."numeroReferencia", pt."numeroFactura",
              (COALESCE(pt."penalidad", false) OR pt."penalidadPlanId" IS NOT NULL) AS "esPenalidad",
              CASE WHEN jsonb_typeof(pt."documentosAdjuntos") = 'array'
                   THEN jsonb_array_length(pt."documentosAdjuntos") ELSE 0 END AS "comprobantes",
              -- El comprobante de la inscripción puede estar en la ficha del titular.
              (p."reciboInscripcion" IS NOT NULL
                 OR (jsonb_typeof(p."documentacion") = 'array' AND jsonb_array_length(p."documentacion") > 0)) AS "docTitular",
              CONCAT_WS(' ', p."primerNombre", p."primerApellido", p."segundoApellido") AS "titular",
              p."contrato", p."plataforma", p."filial",
              COALESCE(NULLIF(TRIM(CONCAT_WS(' ', u."nombre", u."apellido")), ''), pt."gestorRecaudo") AS "gestor"
         FROM "PAGOS_TITULARES" pt
         JOIN "PEOPLE" p ON p."_id" = pt."idPeople"
         LEFT JOIN "USUARIOS_ROLES" u ON u."_id" = pt."gestorRecaudo"
        WHERE ${conds.join(' AND ')}
        ORDER BY pt."fechaPago" DESC, pt."_createdDate" DESC`,
      params),
    queryMany<any>(`SELECT "pagoId", COUNT(*)::int AS n FROM "PAGOS_AJUSTES" GROUP BY "pagoId"`),
    queryMany<any>(`SELECT "pagoId", COUNT(*)::int AS n FROM "PAGOS_BITACORA" WHERE "accion" = 'EDITADO' GROUP BY "pagoId"`),
    queryMany<any>(
      `SELECT b."_id", b."idPeople", b."contrato", b."antes", b."motivo", b."usuarioEmail", b."usuarioNombre",
              b."_createdDate", p."plataforma",
              CONCAT_WS(' ', p."primerNombre", p."primerApellido", p."segundoApellido") AS "titular",
              COALESCE(NULLIF(TRIM(CONCAT_WS(' ', u."nombre", u."apellido")), ''), b."antes"->>'gestorRecaudo') AS "gestor"
         FROM "PAGOS_BITACORA" b
         LEFT JOIN "PEOPLE" p ON p."_id" = b."idPeople"
         LEFT JOIN "USUARIOS_ROLES" u ON u."_id" = b."antes"->>'gestorRecaudo'
        WHERE b."accion" = 'ELIMINADO' AND COALESCE(b."contrato",'') NOT LIKE 'PRB-%'
        ORDER BY b."_createdDate" DESC`),
  ]);

  const nAjustes = new Map(ajustes.map(r => [r.pagoId, r.n]));
  const nEdiciones = new Map(ediciones.map(r => [r.pagoId, r.n]));

  // Las referencias repetidas se buscan en TODO lo visible, no sólo en el rango.
  const veces = new Map<string, number>();
  for (const r of rows) {
    const k = claveReferencia(r.numeroReferencia);
    if (k) veces.set(k, (veces.get(k) ?? 0) + 1);
  }
  const repetidas = new Set(Array.from(veces).filter(([, n]) => n > 1).map(([k]) => k));

  const dentro = (f: string | null) => {
    const d = String(f ?? '').slice(0, 10);
    return (!rango.desde || d >= rango.desde) && (!rango.hasta || d <= rango.hasta);
  };

  const pagos: PagoAuditado[] = rows.filter(r => dentro(r.fechaPago)).map(r => {
    const numCuota = r.numCuota === null || r.numCuota === undefined ? null : Number(r.numCuota);
    const validado = r.validado === true;
    const creado = r._createdDate ? new Date(r._createdDate).toISOString() : null;
    const base = {
      validado,
      automatica: esVerificacionAutomatica({ numCuota, validado, validadoPor: r.validadoPor, createdBy: r.createdBy, creado }),
      registradoPor: r.createdBy,
      validadoPor: r.validadoPor,
      referencia: r.numeroReferencia,
      creado,
      ajustes: nAjustes.get(r._id) ?? 0,
      ediciones: nEdiciones.get(r._id) ?? 0,
    };
    const comprobantes = Number(r.comprobantes) || 0;
    return {
      ...base,
      id: r._id,
      idPeople: r.idPeople,
      titular: String(r.titular || '').trim(),
      contrato: r.contrato,
      plataforma: r.plataforma,
      filial: r.filial,
      gestor: r.gestor,
      fechaPago: r.fechaPago,
      fechaValidacion: r.fechaValidacion,
      numCuota,
      concepto: conceptoDe({ numCuota, penalidad: r.esPenalidad }),
      monto: Number(r.valorPagado) || 0,
      medioPago: r.medioPago,
      factura: String(r.numeroFactura ?? '').trim() || null,
      comprobantes,
      alertas: alertasDe(
        { ...base, conComprobante: comprobantes > 0 || (numCuota === 0 && r.docTitular === true) },
        repetidas),
    };
  });

  const incluidas = (plataforma: string | null) => {
    if (!scope.filter) return true;
    const esta = scope.filter.values.includes(String(plataforma ?? '').toLowerCase());
    return scope.filter.type === 'include' ? esta : !esta;
  };

  const eliminados: PagoEliminado[] = borrados
    .filter(b => incluidas(b.plataforma))
    .filter(b => !soloPropios || (b.antes?.gestorRecaudo === gestorId && Number(b.antes?.numCuota) !== 0))
    .filter(b => dentro(new Date(b._createdDate).toISOString()))
    .map(b => ({
      id: b._id,
      idPeople: b.idPeople,
      titular: String(b.titular || '').trim(),
      contrato: b.contrato,
      gestor: b.gestor,
      fechaPago: b.antes?.fechaPago ? String(b.antes.fechaPago).slice(0, 10) : null,
      numCuota: b.antes?.numCuota ?? null,
      monto: Number(b.antes?.valorPagado) || 0,
      estabaVerificado: b.antes?.validado === true,
      motivo: b.motivo,
      eliminadoPor: b.usuarioNombre || b.usuarioEmail,
      eliminadoEn: new Date(b._createdDate).toISOString(),
    }));

  return { pagos, eliminados, soloPropios };
}
