/**
 * Recaudos › Vigencias — reglas puras (cliente y servidor).
 *
 * Una vigencia es el período de cobro de un mes y lleva el nombre del mes en que
 * TERMINA: "Diciembre 2026" va del 28-nov 00:00 al 27-dic 24:00. Todas las fechas
 * son de Chile; el día completo cuenta (empieza a las 00:00 del primer día y termina
 * a las 24:00 del último).
 *
 * Contratos nuevos: los creados desde el primer día hasta el día de corte son
 * OBLIGATORIOS en esa vigencia; los creados desde `opcionalDesde` hasta el último día
 * son OPCIONALES (todavía no les toca pagar la primera cuota).
 */
import { MESES } from './vigencias-comerciales'

export interface ReglaVigencia {
  /** Día del mes anterior en que empieza la vigencia (28). */
  diaInicio: number
  /** Día del mes en que termina (27). */
  diaFin: number
  /** Último día en que un contrato nuevo aún es obligatorio (21). */
  diaOpcional: number
}

export const REGLA_INICIAL: ReglaVigencia = { diaInicio: 28, diaFin: 27, diaOpcional: 21 }

export interface VigenciaRecaudo {
  _id: string
  anio: number
  mes: number
  /** 'YYYY-MM-DD' */
  primerDia: string
  ultimoDia: string
  opcionalDesde: string
}

export const etiquetaVigenciaRecaudo = (v: Pick<VigenciaRecaudo, 'anio' | 'mes'>) => `${MESES[v.mes - 1]} ${v.anio}`

const p2 = (n: number) => String(n).padStart(2, '0')
const iso = (a: number, m: number, d: number) => {
  const x = new Date(Date.UTC(a, m - 1, d))
  return `${x.getUTCFullYear()}-${p2(x.getUTCMonth() + 1)}-${p2(x.getUTCDate())}`
}
const ultimoDelMes = (a: number, m: number) => new Date(Date.UTC(a, m, 0)).getUTCDate()

export function sumarDias(dia: string, n: number): string {
  const [a, m, d] = dia.split('-').map(Number)
  return iso(a, m, d + n)
}

export function diasEntre(desde: string, hasta: string): number {
  return Math.round((Date.parse(hasta) - Date.parse(desde)) / 86_400_000)
}

export function validarRegla(r: ReglaVigencia): string | null {
  const ok = (n: number) => Number.isInteger(n) && n >= 1 && n <= 31
  if (!ok(r.diaInicio) || !ok(r.diaFin) || !ok(r.diaOpcional)) return 'Los días deben ser números entre 1 y 31.'
  if (r.diaFin >= r.diaInicio) return 'El día en que termina debe ser menor al día en que empieza (la vigencia cruza de un mes al siguiente).'
  if (r.diaOpcional < 1 || r.diaOpcional >= r.diaFin) return 'El día de corte de obligatorios debe ser anterior al último día de la vigencia.'
  return null
}

/** Fechas de la vigencia que TERMINA en `mes` de `anio`, según la regla (días ajustados al largo del mes). */
export function armarVigencia(anio: number, mes: number, r: ReglaVigencia): Omit<VigenciaRecaudo, '_id'> {
  const mesAnt = mes === 1 ? 12 : mes - 1
  const anioAnt = mes === 1 ? anio - 1 : anio
  const diaIni = Math.min(r.diaInicio, ultimoDelMes(anioAnt, mesAnt))
  const diaFin = Math.min(r.diaFin, ultimoDelMes(anio, mes))
  const diaOpc = Math.min(r.diaOpcional + 1, diaFin)
  return {
    anio, mes,
    primerDia: iso(anioAnt, mesAnt, diaIni),
    ultimoDia: iso(anio, mes, diaFin),
    opcionalDesde: iso(anio, mes, diaOpc),
  }
}

/** Valida las fechas de una vigencia editada a mano. */
export function validarFechas(f: { primerDia: string; ultimoDia: string; opcionalDesde: string }): string | null {
  const fecha = /^\d{4}-\d{2}-\d{2}$/
  if (![f.primerDia, f.ultimoDia, f.opcionalDesde].every(x => fecha.test(x || ''))) return 'Indica las tres fechas.'
  if (f.ultimoDia < f.primerDia) return 'El último día no puede ser anterior al primero.'
  if (diasEntre(f.primerDia, f.ultimoDia) > 45) return 'La vigencia supera 45 días; revisa las fechas.'
  if (f.opcionalDesde < f.primerDia || f.opcionalDesde > f.ultimoDia) return 'El día desde el que es opcional debe caer dentro de la vigencia.'
  return null
}

/** ¿Un contrato creado ese día (fecha de Chile) es opcional en esta vigencia? */
export function esOpcionalEn(v: Pick<VigenciaRecaudo, 'primerDia' | 'ultimoDia' | 'opcionalDesde'>, creadoDia: string | null): boolean {
  if (!creadoDia) return false
  const d = creadoDia.slice(0, 10)
  return d >= v.opcionalDesde && d <= v.ultimoDia
}

/** Último día efectivo de cobro: el de la vigencia o, si el gestor tiene extensión, ése. */
export function ultimoDiaEfectivo(v: Pick<VigenciaRecaudo, 'ultimoDia'>, extension?: string | null): string {
  return extension && extension > v.ultimoDia ? extension : v.ultimoDia
}
