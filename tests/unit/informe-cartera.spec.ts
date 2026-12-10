import { test, expect } from '@playwright/test'
import {
  calendarioCuotas, cumplimientoDelMes, antiguedadAlCorte, estadoPlan, segmentoDe, tramoDe,
} from '../../src/lib/informe-cartera'
import { alertasDe, claveReferencia } from '../../src/lib/informe-auditoria'

const plan = { fechaPago: '2026-10-05', numeroCuotas: 6, valorCuota: 100, pagoInscripcion: 50, totalPlan: 650 }
const pago = (numCuota: number, valorPagado: number, fechaPago: string, validado = true) =>
  ({ _id: `${numCuota}-${fechaPago}`, numCuota, valorPagado, fechaPago, validado })

test('la cuota vence el mismo día cada mes y respeta los meses cortos', () => {
  expect(calendarioCuotas('2026-12-31', 3)).toEqual(['2026-12-31', '2027-01-31', '2027-02-28'])
})

test('cumplimiento: la cuota del mes y el atraso van por separado', () => {
  // Debe octubre y noviembre; en diciembre paga una de las atrasadas.
  const r = cumplimientoDelMes(plan, [pago(1, 100, '2026-12-02')], '2026-12')
  expect(r).toMatchObject({ mesEsperado: 100, mesVerificado: 0, atrasoEsperado: 200, atrasoVerificado: 100 })
})

test('cumplimiento: pagada por adelantado cuenta; sin verificar va aparte', () => {
  const adelantado = cumplimientoDelMes(plan, [pago(1, 300, '2026-10-01')], '2026-12')
  expect(adelantado).toMatchObject({ mesEsperado: 100, mesVerificado: 100, atrasoEsperado: 0 })
  const pendiente = cumplimientoDelMes(plan, [pago(1, 200, '2026-10-01'), pago(3, 40, '2026-12-03', false)], '2026-12')
  expect(pendiente).toMatchObject({ mesVerificado: 0, mesPorVerificar: 40 })
})

test('cumplimiento: un pago posterior al mes no cuenta en ese mes', () => {
  const r = cumplimientoDelMes(plan, [pago(1, 100, '2027-01-10')], '2026-10')
  expect(r).toMatchObject({ mesEsperado: 100, mesVerificado: 0 })
})

test('antigüedad: cada cuota en su tramo; la que vence el día del corte no está vencida', () => {
  const r = antiguedadAlCorte(plan, [], '2026-12-05', false)
  expect(r).toMatchObject({ vencido: 200, cuotasVencidas: 2, diasMayor: 61 })
  expect(r!.tramos).toEqual([100, 0, 100, 0, 0])
  expect(tramoDe(181)).toBe(4)
})

test('antigüedad: "solo verificados" ignora lo registrado sin verificar', () => {
  const pagos = [pago(1, 200, '2026-11-01', false)]
  expect(antiguedadAlCorte(plan, pagos, '2026-12-01', false)).toBeNull()
  expect(antiguedadAlCorte(plan, pagos, '2026-12-01', true)!.vencido).toBe(200)
})

test('plan: contado no se cobra; sin fecha de corte va a la lista aparte', () => {
  expect(estadoPlan({ ...plan, pagoInscripcion: 650 })).toBe('sin-cuotas')
  expect(estadoPlan({ ...plan, fechaPago: null })).toBe('sin-datos')
  expect(estadoPlan(plan)).toBe('ok')
})

test('segmentos especiales', () => {
  expect(segmentoDe({ aprobacion: 'FINALIZADA', tipoCartera: 'prejuridico' })).toBe('Finalizado')
  expect(segmentoDe({ tipoCartera: 'castigada' })).toBe('Prejurídico')
  expect(segmentoDe({ penalidadActiva: true })).toBe('Penalidad')
  expect(segmentoDe({ fechaOnHold: '2026-11-01' })).toBe('OnHold')
  expect(segmentoDe({ aprobacion: 'Aprobado', tipoCartera: 'normal' })).toBe('Normal')
})

test('alertas de auditoría', () => {
  const base = {
    validado: true, automatica: false, registradoPor: 'A@x.cl', validadoPor: 'a@x.cl', referencia: '00-123456',
    conComprobante: false, creado: '2026-12-01T00:00:00Z', ajustes: 1, ediciones: 0,
  }
  expect(alertasDe(base, new Set(['00123456']))).toEqual(['mismaPersona', 'referenciaRepetida', 'sinComprobante', 'ajustado'])
  const ahora = new Date('2026-12-10T00:00:00Z')
  expect(alertasDe({ ...base, validado: false, conComprobante: true, ajustes: 0 }, new Set(), ahora)).toEqual(['atrasado'])
  expect(claveReferencia('0')).toBeNull()
})
