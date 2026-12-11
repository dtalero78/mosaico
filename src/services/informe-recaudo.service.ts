/**
 * Recaudos › Informes › Recaudo: los pagos del período.
 *
 * Alcance (resuelto en el servidor):
 *  - RECAUDOS_ASESOR: sólo los pagos a su nombre, sin inscripciones.
 *  - Los demás roles: todo, dentro de su alcance por plataforma.
 */
import 'server-only';
import { queryMany } from '@/lib/postgres';
import { buildPlataformaWhereSql } from '@/lib/recaudos-scope';
import { alcanceInformes } from '@/services/informes-recaudos-alcance';
import { getVigencia } from '@/services/vigencias-recaudo.service';
import { esOpcionalEn } from '@/lib/vigencias-recaudo';
import { conceptoDe, esVerificacionAutomatica, type FilaRecaudo, type CuentaAsignada } from '@/lib/informe-recaudo';

export type FechaBase = 'pago' | 'verificacion';

export async function pagosDelPeriodo(
  session: { role: string; email?: string | null },
  opts: { desde: string; hasta: string; por: FechaBase; vigenciaId?: string | null },
): Promise<{ filas: FilaRecaudo[]; soloPropios: boolean; asignadas: CuentaAsignada[] }> {
  const { soloPropios, gestorId, scope } = await alcanceInformes(session);
  // Con vigencia, el período es el suyo y cada gestor puede tener un último día ampliado.
  const vigencia = opts.vigenciaId ? await getVigencia(opts.vigenciaId) : null;
  if (vigencia) { opts = { ...opts, desde: vigencia.primerDia, hasta: vigencia.ultimoDia }; }
  const columna = opts.por === 'verificacion' ? 'pt."fechaValidacion"' : 'pt."fechaPago"';

  // $3 = vigencia ('' si no hay): une la extensión del gestor que cobró cada pago.
  const conds = [
    `COALESCE(p."contrato",'') NOT LIKE 'PRB-%'`,
    `${columna} BETWEEN $1::date AND COALESCE(ex."ultimoDia", $2::date)`,
  ];
  const params: any[] = [opts.desde, opts.hasta, vigencia?._id ?? ''];
  if (opts.por === 'verificacion') conds.push(`pt."validado" = true`);

  if (soloPropios) {
    params.push(gestorId);
    conds.push(`pt."gestorRecaudo" = $${params.length}`, `pt."numCuota" IS DISTINCT FROM 0`);
  }

  const filtro = buildPlataformaWhereSql(scope, 'p."plataforma"', params.length + 1);
  if (filtro.sql) {
    conds.push(filtro.sql.replace(/^\s*AND\s+/, ''));
    params.push(...filtro.params);
  }

  const rows = await queryMany<any>(
    `SELECT pt."_id", pt."idPeople", pt."fechaPago", pt."fechaValidacion", pt."numCuota",
            pt."valorPagado", pt."descuento", pt."medioPago", pt."banco", pt."validado",
            pt."validadoPor", pt."createdBy", pt."_createdDate",
            (COALESCE(pt."penalidad", false) OR pt."penalidadPlanId" IS NOT NULL) AS "esPenalidad",
            CONCAT_WS(' ', p."primerNombre", p."primerApellido", p."segundoApellido") AS "titular",
            p."numeroId" AS "documento", p."contrato", p."plataforma", p."filial",
            COALESCE(NULLIF(TRIM(CONCAT_WS(' ', u."nombre", u."apellido")), ''), pt."gestorRecaudo") AS "gestor"
       FROM "PAGOS_TITULARES" pt
       JOIN "PEOPLE" p ON p."_id" = pt."idPeople"
       LEFT JOIN "USUARIOS_ROLES" u ON u."_id" = pt."gestorRecaudo"
       LEFT JOIN "VIGENCIAS_RECAUDO_EXTENSIONES" ex ON ex."vigenciaId" = $3 AND ex."gestorId" = pt."gestorRecaudo"
      WHERE ${conds.join(' AND ')}
      ORDER BY ${columna} DESC, pt."_createdDate" DESC`,
    params,
  );

  const filas: FilaRecaudo[] = rows.map(r => {
    const numCuota = r.numCuota === null || r.numCuota === undefined ? null : Number(r.numCuota);
    const validado = r.validado === true;
    return {
      id: r._id,
      idPeople: r.idPeople,
      titular: String(r.titular || '').trim(),
      documento: r.documento,
      contrato: r.contrato,
      plataforma: r.plataforma,
      filial: r.filial,
      fechaPago: r.fechaPago,
      fechaValidacion: r.fechaValidacion,
      numCuota,
      concepto: conceptoDe({ numCuota, penalidad: r.esPenalidad }),
      monto: Number(r.valorPagado) || 0,
      descuento: Number(r.descuento) || 0,
      medioPago: r.medioPago,
      banco: r.banco,
      gestor: r.gestor,
      validado,
      automatica: esVerificacionAutomatica({
        numCuota, validado, validadoPor: r.validadoPor, createdBy: r.createdBy,
        creado: r._createdDate ? new Date(r._createdDate).toISOString() : null,
      }),
    };
  });

  // Cuentas asignadas a cada gestor: titulares vigentes (aprobados, activos, no
  // finalizados) con gestor de recaudo. Mismo alcance que los pagos.
  const cond2 = [
    `p."tipoUsuario" = 'TITULAR'`,
    `p."gestorRecaudo" IS NOT NULL`,
    `LOWER(COALESCE(p."aprobacion",'')) IN ('aprobado','aprobada')`,
    `COALESCE(p."estadoInactivo", false) = false`,
    `COALESCE(p."estado",'') <> 'FINALIZADA'`,
    `COALESCE(p."contrato",'') NOT LIKE 'PRB-%'`,
  ];
  // $1 desde, $2 hasta, $3 vigencia: igual que arriba, para medir el pago con la extensión de SU gestor.
  const params2: any[] = [opts.desde, opts.hasta, vigencia?._id ?? ''];
  if (soloPropios) { params2.push(gestorId); cond2.push(`p."gestorRecaudo" = $${params2.length}`); }
  const filtro2 = buildPlataformaWhereSql(scope, 'p."plataforma"', params2.length + 1);
  if (filtro2.sql) { cond2.push(filtro2.sql.replace(/^\s*AND\s+/, '')); params2.push(...filtro2.params); }
  const cuentas = await queryMany<any>(
    `SELECT p."_id" AS "idPeople", p."plataforma", p."filial",
            (p."_createdDate" AT TIME ZONE 'America/Santiago')::date AS "creadoDia",
            COALESCE(NULLIF(TRIM(CONCAT_WS(' ', u."nombre", u."apellido")), ''), p."gestorRecaudo") AS "gestor",
            EXISTS (
              SELECT 1 FROM "PAGOS_TITULARES" pt
               WHERE pt."idPeople" = p."_id" AND pt."numCuota" IS DISTINCT FROM 0
                 AND NOT (COALESCE(pt."penalidad", false) OR pt."penalidadPlanId" IS NOT NULL)
                 AND ${columna} BETWEEN $1::date AND COALESCE(ex."ultimoDia", $2::date)
                 ${opts.por === 'verificacion' ? 'AND pt."validado" = true' : ''}
            ) AS "pago"
       FROM "PEOPLE" p
       LEFT JOIN "USUARIOS_ROLES" u ON u."_id" = p."gestorRecaudo"
       LEFT JOIN "VIGENCIAS_RECAUDO_EXTENSIONES" ex ON ex."vigenciaId" = $3 AND ex."gestorId" = p."gestorRecaudo"
      WHERE ${cond2.join(' AND ')}`,
    params2,
  );
  const asignadas: CuentaAsignada[] = cuentas.map(c => ({
    idPeople: c.idPeople, gestor: String(c.gestor || '').trim(), filial: c.filial, plataforma: c.plataforma,
    pago: c.pago === true,
    opcional: !!vigencia && esOpcionalEn(vigencia, c.creadoDia ? String(c.creadoDia) : null),
  }));

  return { filas, soloPropios, asignadas };
}
