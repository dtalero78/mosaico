import { test, expect } from '@playwright/test'
import {
  agrupar, totalizar, grupoDe, conceptoDe, esVerificacionAutomatica, LINEA_INSCRIPCIONES,
  type FilaRecaudo,
} from '../../src/lib/informe-recaudo'
import { diferenciasPago } from '../../src/lib/pagos-bitacora'

const fila = (p: Partial<FilaRecaudo>): FilaRecaudo => ({
  id: 'x', idPeople: 'p', titular: 'T', documento: null, contrato: null, plataforma: 'Chile', filial: null,
  fechaPago: '2026-12-01', fechaValidacion: null, numCuota: 1, concepto: 'Cuota', monto: 100, descuento: 0,
  medioPago: null, banco: null, gestor: 'Ana', validado: false, automatica: false, ...p,
})

test('verificado y por verificar se suman aparte y el descuento no entra al monto', () => {
  const t = totalizar([fila({ validado: true, monto: 90, descuento: 25 }), fila({ monto: 50 })])
  expect(t).toMatchObject({ pagos: 2, verificado: 90, porVerificar: 50, total: 140, descuento: 25 })
})

test('la inscripción va en su propia línea, al final, no al gestor', () => {
  const g = agrupar([
    fila({ concepto: 'Inscripción', numCuota: 0, monto: 999 }),
    fila({ gestor: 'Ana', monto: 100 }),
    fila({ gestor: 'Berta', monto: 300 }),
  ], 'gestor')
  expect(g.map(x => x.nombre)).toEqual(['Berta', 'Ana', LINEA_INSCRIPCIONES])
})

test('el mismo medio de pago escrito distinto es un solo grupo', () => {
  const nombres = ['Transferencia', 'TRANSFERENCIA ', 'transferencia'].map(m => grupoDe(fila({ medioPago: m }), 'medioPago'))
  expect(new Set(nombres)).toEqual(new Set(['Transferencia']))
  expect(grupoDe(fila({ medioPago: 'PIE TRANSFERENCIA' }), 'medioPago')).toBe('Pie Transferencia')
})

test('concepto: la penalidad manda; un pago sin número de cuota es cuota', () => {
  expect(conceptoDe({ numCuota: 0 })).toBe('Inscripción')
  expect(conceptoDe({ numCuota: null })).toBe('Cuota')
  expect(conceptoDe({ numCuota: null, penalidad: true })).toBe('Penalidad')
})

test('verificación automática: sólo inscripciones antiguas verificadas por quien las creó', () => {
  const base = { numCuota: 0, validado: true, validadoPor: 'a@x', createdBy: 'a@x', creado: '2026-08-10T00:00:00Z' }
  expect(esVerificacionAutomatica(base)).toBe(true)
  expect(esVerificacionAutomatica({ ...base, creado: '2026-09-20T00:00:00Z' })).toBe(false)
  expect(esVerificacionAutomatica({ ...base, validadoPor: 'otra@x' })).toBe(false)
  expect(esVerificacionAutomatica({ ...base, numCuota: 1 })).toBe(false)
})

test('bitácora: sin cambios reales no se registra nada', () => {
  const antes = { valorPagado: '115000.00', descuento: null, fechaPago: '2026-12-01', numCuota: 1, medioPago: 'Webpay' }
  expect(diferenciasPago(antes, { ...antes, valorPagado: 115000, descuento: 0, saldo: 5 })).toBeNull()
})

test('bitácora: guarda sólo lo que cambió, con antes y después', () => {
  const antes = { valorPagado: '115000.00', fechaPago: '2026-12-01', medioPago: 'Webpay' }
  expect(diferenciasPago(antes, { ...antes, valorPagado: 90000 })).toEqual({
    antes: { valorPagado: 115000 }, despues: { valorPagado: 90000 },
  })
})
