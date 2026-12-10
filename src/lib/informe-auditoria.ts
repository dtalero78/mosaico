/**
 * Recaudos › Informes › Gestión y auditoría: alertas (reglas puras).
 * Una alerta señala algo para revisar; no prueba que haya un error.
 */

export const DIAS_SIN_VERIFICAR = 3

export const ALERTAS = {
  mismaPersona: 'Misma persona registró y verificó',
  referenciaRepetida: 'Referencia repetida',
  sinComprobante: 'Sin comprobante',
  atrasado: `Sin verificar hace más de ${DIAS_SIN_VERIFICAR} días`,
  ajustado: 'Ajustado después de verificar',
  editado: 'Editado antes de verificar',
} as const

export type Alerta = keyof typeof ALERTAS

/** Referencia comparable; vacía o muy corta ("0", "123") no sirve para comparar. */
export function claveReferencia(ref: string | null | undefined): string | null {
  const k = String(ref ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
  return k.length >= 4 && !/^0+$/.test(k) ? k : null
}

export function alertasDe(
  p: {
    validado: boolean
    automatica: boolean
    registradoPor: string | null
    validadoPor: string | null
    referencia: string | null
    conComprobante: boolean
    creado: string | null
    ajustes: number
    ediciones: number
  },
  referenciasRepetidas: Set<string>,
  ahora: Date = new Date(),
): Alerta[] {
  const out: Alerta[] = []
  const quien = (v: string | null) => String(v ?? '').trim().toLowerCase()
  if (p.validado && !p.automatica && quien(p.registradoPor) && quien(p.registradoPor) === quien(p.validadoPor)) {
    out.push('mismaPersona')
  }
  const ref = claveReferencia(p.referencia)
  if (ref && referenciasRepetidas.has(ref)) out.push('referenciaRepetida')
  if (!p.conComprobante) out.push('sinComprobante')
  if (!p.validado && p.creado && ahora.getTime() - Date.parse(p.creado) > DIAS_SIN_VERIFICAR * 86_400_000) {
    out.push('atrasado')
  }
  if (p.ajustes > 0) out.push('ajustado')
  if (p.ediciones > 0) out.push('editado')
  return out
}
