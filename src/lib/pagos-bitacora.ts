/**
 * Qué cambios de un pago sin verificar se registran en PAGOS_BITACORA.
 * Regla pura (sin BD) para poder probarla.
 */

export const CAMPOS_BITACORA = ['valorPagado', 'descuento', 'fechaPago', 'numCuota', 'medioPago'] as const;

export const MOTIVO_ELIMINACION_MIN = 10;

const NUMERICOS = new Set<string>(['valorPagado', 'descuento', 'numCuota']);

/** "115000.00" y 115000 son lo mismo; '' y null también. */
function normalizar(campo: string, v: unknown): string | number | null {
  if (v === null || v === undefined || v === '') return null;
  if (NUMERICOS.has(campo)) {
    const n = Number(v);
    return Number.isFinite(n) ? n : String(v);
  }
  const s = v instanceof Date ? v.toISOString() : String(v);
  return campo === 'fechaPago' ? s.slice(0, 10) : s.trim();
}

/** Los campos que cambiaron, con su antes y después; null si no cambió ninguno. */
export function diferenciasPago(
  antes: Record<string, any>,
  despues: Record<string, any>,
): { antes: Record<string, unknown>; despues: Record<string, unknown> } | null {
  const a: Record<string, unknown> = {};
  const d: Record<string, unknown> = {};
  for (const campo of CAMPOS_BITACORA) {
    const x = normalizar(campo, antes[campo]);
    const y = normalizar(campo, despues[campo]);
    // descuento vacío y 0 son lo mismo
    if (campo === 'descuento' && (x ?? 0) === (y ?? 0)) continue;
    if (x !== y) { a[campo] = x; d[campo] = y; }
  }
  return Object.keys(a).length ? { antes: a, despues: d } : null;
}
