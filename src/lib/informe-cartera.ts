/**
 * Recaudos › Informes › Cumplimiento y Cartera: reglas puras.
 *
 *  - Calendario: la cuota k vence en fechaPago + (k-1) meses (igual que src/lib/mora.ts).
 *  - Lo cubierto de cada cuota sale de asignarPagos() (src/lib/cuotas-pagos.ts):
 *    un pago adelantado cuenta y los abonos suman por su monto.
 *  - Sólo cuentan los pagos con fecha de pago hasta el momento que se mira.
 */
import { asignarPagos, montoDe, type PagoAsignable } from './cuotas-pagos'

export type Segmento = 'Normal' | 'Prejurídico' | 'Penalidad' | 'OnHold' | 'Finalizado'

export const SEGMENTOS_ESPECIALES: Segmento[] = ['Prejurídico', 'Penalidad', 'OnHold', 'Finalizado']

export function segmentoDe(c: {
  aprobacion?: string | null
  estado?: string | null
  tipoCartera?: string | null
  penalidadActiva?: boolean | null
  fechaOnHold?: string | Date | null
}): Segmento {
  if ([c.aprobacion, c.estado].some(v => String(v ?? '').toUpperCase() === 'FINALIZADA')) return 'Finalizado'
  const t = String(c.tipoCartera ?? '').toLowerCase()
  if (['prejuridico', 'juridico', 'castigada'].includes(t)) return 'Prejurídico'
  if (c.penalidadActiva || t === 'penalidad') return 'Penalidad'
  return c.fechaOnHold ? 'OnHold' : 'Normal'
}

export interface PlanContrato {
  fechaPago: string | null
  numeroCuotas: unknown
  valorCuota: unknown
  pagoInscripcion: unknown
  totalPlan: unknown
}

/**
 * 'sin-cuotas' = pagó todo al contado (nada que cobrar).
 * 'sin-datos'  = hay deuda pero falta la fecha de corte o el plan.
 */
export function estadoPlan(p: PlanContrato): 'ok' | 'sin-cuotas' | 'sin-datos' {
  const total = montoDe(p.totalPlan)
  if (total > 0 && total - montoDe(p.pagoInscripcion) <= 0) return 'sin-cuotas'
  const anio = Number(String(p.fechaPago ?? '').slice(0, 4))
  const ok = anio >= 2015 && anio <= 2100 && montoDe(p.numeroCuotas) > 0 && montoDe(p.valorCuota) > 0
  return ok ? 'ok' : 'sin-datos'
}

/** Vencimientos de las cuotas 1..N en 'YYYY-MM-DD' (índice 0 = cuota 1). */
export function calendarioCuotas(fechaPago: string, numeroCuotas: number): string[] {
  const [a, m, d] = fechaPago.slice(0, 10).split('-').map(Number)
  return Array.from({ length: numeroCuotas }, (_v, i) => {
    const ultimo = new Date(Date.UTC(a, m - 1 + i + 1, 0)).getUTCDate()
    return new Date(Date.UTC(a, m - 1 + i, Math.min(d, ultimo))).toISOString().slice(0, 10)
  })
}

export interface PagoCartera extends PagoAsignable {
  fechaPago?: string | null
}

/** Lo cubierto de cada cuota (índice = número de cuota) con los pagos que cumplen el filtro. */
function cubiertoPorCuota(plan: PlanContrato, pagos: PagoCartera[], filtro: (p: PagoCartera) => boolean): number[] {
  return asignarPagos({
    inscripcion: montoDe(plan.pagoInscripcion),
    valorCuota: montoDe(plan.valorCuota),
    numeroCuotas: Math.floor(montoDe(plan.numeroCuotas)),
    pagos: pagos.filter(filtro),
  }).cuotas.map(c => c.cubierto)
}

const dia = (p: PagoCartera) => String(p.fechaPago ?? '').slice(0, 10)

export interface Cumplimiento {
  /** Cuotas que vencen en el mes. */
  mesEsperado: number
  mesVerificado: number
  mesPorVerificar: number
  /** Lo que ya estaba vencido y sin pagar al empezar el mes. */
  atrasoEsperado: number
  atrasoVerificado: number
  atrasoPorVerificar: number
}

/** `mes` = 'YYYY-MM'. Devuelve null si ese mes no había nada que cobrar. */
export function cumplimientoDelMes(plan: PlanContrato, pagos: PagoCartera[], mes: string): Cumplimiento | null {
  return cumplimientoDelPeriodo(plan, pagos, { inicio: `${mes}-01`, fin: `${mes}-31` })
}

export interface OpcionesPeriodo {
  /** 'YYYY-MM-DD', ambos días incluidos. */
  inicio: string
  fin: string
  /** Último día hasta el que se cuentan los pagos (extensión del gestor); por defecto `fin`. */
  finPagos?: string
  /** Contrato nuevo en la ventana opcional: su primera cuota no se exige en este período. */
  cuotaUnoOpcional?: boolean
}

export function cumplimientoDelPeriodo(plan: PlanContrato, pagos: PagoCartera[], o: OpcionesPeriodo): Cumplimiento | null {
  const valor = montoDe(plan.valorCuota)
  const vence = calendarioCuotas(String(plan.fechaPago), Math.floor(montoDe(plan.numeroCuotas)))
  const inicio = o.inicio
  const fin = o.fin
  const finPagos = o.finPagos && o.finPagos > fin ? o.finPagos : fin

  const antes = cubiertoPorCuota(plan, pagos, p => dia(p) < inicio)
  const alCierre = cubiertoPorCuota(plan, pagos, p => dia(p) <= finPagos)
  const alCierreVerificado = cubiertoPorCuota(plan, pagos, p => dia(p) <= finPagos && p.validado === true)
  const antesVerificado = cubiertoPorCuota(plan, pagos, p => dia(p) < inicio && p.validado === true)

  const r: Cumplimiento = {
    mesEsperado: 0, mesVerificado: 0, mesPorVerificar: 0,
    atrasoEsperado: 0, atrasoVerificado: 0, atrasoPorVerificar: 0,
  }
  vence.forEach((fecha, i) => {
    const n = i + 1
    if (fecha >= inicio && fecha <= fin) {
      if (o.cuotaUnoOpcional && n === 1) return
      r.mesEsperado += valor
      r.mesVerificado += alCierreVerificado[n]
      r.mesPorVerificar += Math.max(0, alCierre[n] - alCierreVerificado[n])
    } else if (fecha < inicio) {
      const pendiente = valor - antes[n]
      if (pendiente <= 0.5) return
      const recuperado = Math.max(0, alCierre[n] - antes[n])
      const verificado = Math.min(recuperado, Math.max(0, alCierreVerificado[n] - antesVerificado[n]))
      r.atrasoEsperado += pendiente
      r.atrasoVerificado += verificado
      r.atrasoPorVerificar += recuperado - verificado
    }
  })
  return r.mesEsperado || r.atrasoEsperado ? r : null
}

export interface BolsaCorte { esperado: number; verificado: number; porVerificar: number }
export interface CumplimientoCorte { obligatorio: BolsaCorte; opcional: BolsaCorte }

/**
 * Lo que un contrato debía pagar en un corte (vigencia) y lo cobrado hasta `hasta`.
 * Las cuotas que vencen entre `inicio` y `fin` van en "obligatorio", salvo la primera
 * de un contrato nuevo en la ventana opcional, que va en "opcional". Sólo cuentan los
 * pagos con fecha de pago hasta `hasta`. El atraso de cortes anteriores no entra aquí.
 */
export function cumplimientoPorCorte(
  plan: PlanContrato, pagos: PagoCartera[],
  o: { inicio: string; fin: string; hasta: string; cuotaUnoOpcional?: boolean },
): CumplimientoCorte {
  const r: CumplimientoCorte = {
    obligatorio: { esperado: 0, verificado: 0, porVerificar: 0 },
    opcional: { esperado: 0, verificado: 0, porVerificar: 0 },
  }
  const valor = montoDe(plan.valorCuota)
  const vence = calendarioCuotas(String(plan.fechaPago), Math.floor(montoDe(plan.numeroCuotas)))
  const alHasta = cubiertoPorCuota(plan, pagos, p => dia(p) <= o.hasta)
  const alHastaVerificado = cubiertoPorCuota(plan, pagos, p => dia(p) <= o.hasta && p.validado === true)
  vence.forEach((fecha, i) => {
    if (fecha < o.inicio || fecha > o.fin) return
    const n = i + 1
    const b = o.cuotaUnoOpcional && n === 1 ? r.opcional : r.obligatorio
    const verificado = Math.min(valor, alHastaVerificado[n])
    b.esperado += valor
    b.verificado += verificado
    b.porVerificar += Math.max(0, Math.min(valor, alHasta[n]) - verificado)
  })
  return r
}

export const TRAMOS = ['1–30 días', '31–60 días', '61–90 días', '91–180 días', 'Más de 180 días'] as const

export function tramoDe(dias: number): number {
  return dias <= 30 ? 0 : dias <= 60 ? 1 : dias <= 90 ? 2 : dias <= 180 ? 3 : 4
}

export interface Antiguedad {
  /** Monto vencido por tramo (mismo orden que TRAMOS). */
  tramos: number[]
  vencido: number
  cuotasVencidas: number
  diasMayor: number
}

/** Deuda vencida a la fecha de corte. Una cuota que vence ese mismo día aún no está vencida. */
export function antiguedadAlCorte(
  plan: PlanContrato, pagos: PagoCartera[], corte: string, soloVerificados: boolean,
): Antiguedad | null {
  const valor = montoDe(plan.valorCuota)
  const vence = calendarioCuotas(String(plan.fechaPago), Math.floor(montoDe(plan.numeroCuotas)))
  const cubierto = cubiertoPorCuota(plan, pagos, p => dia(p) <= corte && (!soloVerificados || p.validado === true))

  const r: Antiguedad = { tramos: [0, 0, 0, 0, 0], vencido: 0, cuotasVencidas: 0, diasMayor: 0 }
  vence.forEach((fecha, i) => {
    if (fecha >= corte) return
    const falta = valor - cubierto[i + 1]
    if (falta <= 0.5) return
    const dias = Math.round((Date.parse(corte) - Date.parse(fecha)) / 86_400_000)
    r.tramos[tramoDe(dias)] += falta
    r.vencido += falta
    r.cuotasVencidas += 1
    r.diasMayor = Math.max(r.diasMayor, dias)
  })
  return r.cuotasVencidas ? r : null
}
