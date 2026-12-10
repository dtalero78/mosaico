/**
 * PAGOS_BITACORA: rastro de pagos eliminados y de cambios antes de verificar.
 * Sólo INSERT. Quien llama debe hacerlo dentro de la misma transacción que el
 * cambio, para que no quede un cambio sin registro.
 */
import 'server-only';
import { query } from '@/lib/postgres';
import { ids } from '@/lib/id-generator';
import { diferenciasPago } from '@/lib/pagos-bitacora';

export interface ActorPago {
  email?: string | null;
  nombre?: string | null;
  rol?: string | null;
}

/** `query` de lib/postgres o el `client.query` de una transacción. */
type Ejecutar = (sql: string, params: any[]) => Promise<unknown>;

const porDefecto: Ejecutar = (sql, params) => query(sql, params);

async function insertar(
  fila: {
    pago: Record<string, any>;
    accion: 'ELIMINADO' | 'EDITADO';
    origen: string;
    antes: unknown;
    despues: unknown;
    motivo: string | null;
    actor: ActorPago;
  },
  ejecutar: Ejecutar,
): Promise<void> {
  await ejecutar(
    `INSERT INTO "PAGOS_BITACORA" ("_id","pagoId","idPeople","contrato","accion","origen","antes","despues",
        "motivo","usuarioEmail","usuarioNombre","usuarioRol")
     VALUES ($1,$2,$3,(SELECT "contrato" FROM "PEOPLE" WHERE "_id" = $12),$4,$5,$6::jsonb,$7::jsonb,$8,$9,$10,$11)`,
    [
      `pbit_${ids.audit()}`, fila.pago._id, fila.pago.idPeople ?? null, fila.accion, fila.origen,
      JSON.stringify(fila.antes), fila.despues ? JSON.stringify(fila.despues) : null, fila.motivo,
      fila.actor.email ?? null, fila.actor.nombre ?? null, fila.actor.rol ?? null, fila.pago.idPeople ?? null,
    ],
  );
}

/** Copia completa del pago antes de borrarlo. */
export async function registrarEliminacion(
  pago: Record<string, any>, motivo: string, actor: ActorPago, ejecutar: Ejecutar = porDefecto,
): Promise<void> {
  await insertar({ pago, accion: 'ELIMINADO', origen: 'FICHA', antes: pago, despues: null, motivo, actor }, ejecutar);
}

/** No escribe nada si no cambió monto, descuento, fecha, cuota ni medio de pago. */
export async function registrarEdicion(
  antes: Record<string, any>, despues: Record<string, any>, origen: string, actor: ActorPago,
  ejecutar: Ejecutar = porDefecto,
): Promise<void> {
  const dif = diferenciasPago(antes, despues);
  if (!dif) return;
  await insertar({ pago: antes, accion: 'EDITADO', origen, antes: dif.antes, despues: dif.despues, motivo: null, actor }, ejecutar);
}
