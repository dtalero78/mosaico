/**
 * Recaudos › Informes › Recaudo: los pagos del período.
 *
 * Alcance (resuelto en el servidor):
 *  - RECAUDOS_ASESOR: sólo los pagos a su nombre, sin inscripciones.
 *  - Los demás roles: todo, dentro de su alcance por plataforma.
 */
import 'server-only';
import { queryMany, queryOne } from '@/lib/postgres';
import { computePlataformaScope, getSessionPlataforma, buildPlataformaWhereSql } from '@/lib/recaudos-scope';
import { conceptoDe, esVerificacionAutomatica, type FilaRecaudo } from '@/lib/informe-recaudo';

export type FechaBase = 'pago' | 'verificacion';

export async function pagosDelPeriodo(
  session: { role: string; email?: string | null },
  opts: { desde: string; hasta: string; por: FechaBase },
): Promise<{ filas: FilaRecaudo[]; soloPropios: boolean }> {
  const soloPropios = session.role === 'RECAUDOS_ASESOR';
  const columna = opts.por === 'verificacion' ? 'pt."fechaValidacion"' : 'pt."fechaPago"';

  const conds = [
    `COALESCE(p."contrato",'') NOT LIKE 'PRB-%'`,
    `${columna} BETWEEN $1::date AND $2::date`,
  ];
  const params: any[] = [opts.desde, opts.hasta];
  if (opts.por === 'verificacion') conds.push(`pt."validado" = true`);

  if (soloPropios) {
    const yo = await queryOne<{ _id: string }>(
      `SELECT "_id" FROM "USUARIOS_ROLES" WHERE LOWER("email") = LOWER($1) AND "rol" = 'RECAUDOS_ASESOR' LIMIT 1`,
      [session.email ?? ''],
    );
    if (!yo) return { filas: [], soloPropios };
    params.push(yo._id);
    conds.push(`pt."gestorRecaudo" = $${params.length}`, `pt."numCuota" IS DISTINCT FROM 0`);
  }

  const scope = computePlataformaScope(session.role, await getSessionPlataforma(session.email));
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

  return { filas, soloPropios };
}
