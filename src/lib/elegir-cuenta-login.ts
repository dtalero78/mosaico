/**
 * Qué cuenta entra cuando lo tecleado en el login coincide con VARIAS.
 *
 * El correo no identifica a una persona: los hermanos comparten el del apoderado
 * y un alumno que vuelve con otro contrato tiene una cuenta nueva junto a la
 * anterior (bloqueada). El `userLogin` sí es único.
 */

export interface CuentaCandidata {
  /** La clave tecleada es la de esta cuenta. */
  claveOk: boolean;
  activo: boolean;
  /** Contrato vencido (sólo cuenta para alumnos o cuentas inactivas). */
  vencido: boolean;
  rol: string;
}

export type Eleccion<T> =
  | { tipo: 'ENTRA'; cuenta: T }
  | { tipo: 'BLOCKED' }
  | { tipo: 'EXPIRED' }
  | { tipo: 'INVALIDA' };

function impedimento(c: CuentaCandidata): 'BLOCKED' | 'EXPIRED' | null {
  if (!c.activo) return c.vencido ? 'EXPIRED' : 'BLOCKED';
  if (c.rol === 'ESTUDIANTE' && c.vencido) return 'EXPIRED';
  return null;
}

/** `cuentas` viene en orden de preferencia: la primera gana en caso de empate. */
export function elegirCuentaLogin<T extends CuentaCandidata>(cuentas: T[]): Eleccion<T> {
  if (cuentas.length === 0) return { tipo: 'INVALIDA' };

  const conClave = cuentas.filter((c) => c.claveOk);
  const habilitada = conClave.find((c) => !impedimento(c));
  if (habilitada) return { tipo: 'ENTRA', cuenta: habilitada };

  // La clave es de una cuenta que no puede entrar: se dice por qué.
  if (conClave.length > 0) return { tipo: impedimento(conClave[0])! };

  // La clave no es de ninguna. Si además ninguna puede entrar, se avisa eso.
  if (cuentas.every((c) => impedimento(c))) return { tipo: impedimento(cuentas[0])! };

  return { tipo: 'INVALIDA' };
}
