import { test, expect } from '@playwright/test'
import { armarVigencia, esOpcionalEn, validarRegla, validarFechas, ultimoDiaEfectivo, REGLA_INICIAL } from '../../src/lib/vigencias-recaudo'
import { cumplimientoDelPeriodo } from '../../src/lib/informe-cartera'

/** El ejemplo del usuario: Diciembre 2026 = 28-nov 00:00 a 27-dic 24:00; contratos desde el 22 son opcionales. */
const DIC = armarVigencia(2026, 12, REGLA_INICIAL)

test('la vigencia de diciembre de 2026 va del 28-nov al 27-dic', () => {
  expect(DIC.primerDia).toBe('2026-11-28')
  expect(DIC.ultimoDia).toBe('2026-12-27')
  expect(DIC.opcionalDesde).toBe('2026-12-22')
})

test('enero cruza el año y febrero ajusta el día al largo del mes', () => {
  const ene = armarVigencia(2027, 1, REGLA_INICIAL)
  expect([ene.primerDia, ene.ultimoDia]).toEqual(['2026-12-28', '2027-01-27'])
  const feb = armarVigencia(2027, 2, { ...REGLA_INICIAL, diaInicio: 31 })
  expect(feb.primerDia).toBe('2027-01-31')
  const mar = armarVigencia(2027, 3, { ...REGLA_INICIAL, diaInicio: 31 })
  expect(mar.primerDia).toBe('2027-02-28')
})

test('hasta el 21 es obligatorio; del 22 al 27 es opcional; fuera de la vigencia no', () => {
  expect(esOpcionalEn(DIC, '2026-11-28')).toBe(false)
  expect(esOpcionalEn(DIC, '2026-12-21')).toBe(false)
  expect(esOpcionalEn(DIC, '2026-12-22')).toBe(true)
  expect(esOpcionalEn(DIC, '2026-12-27')).toBe(true)
  expect(esOpcionalEn(DIC, '2026-12-28')).toBe(false)
  expect(esOpcionalEn(DIC, null)).toBe(false)
})

test('la regla y las fechas editadas se validan', () => {
  expect(validarRegla(REGLA_INICIAL)).toBeNull()
  expect(validarRegla({ diaInicio: 27, diaFin: 28, diaOpcional: 21 })).not.toBeNull()
  expect(validarRegla({ diaInicio: 28, diaFin: 27, diaOpcional: 27 })).not.toBeNull()
  expect(validarFechas({ primerDia: '2026-11-28', ultimoDia: '2026-12-27', opcionalDesde: '2026-12-22' })).toBeNull()
  expect(validarFechas({ primerDia: '2026-11-28', ultimoDia: '2026-11-27', opcionalDesde: '2026-11-28' })).not.toBeNull()
  expect(validarFechas({ primerDia: '2026-11-28', ultimoDia: '2026-12-27', opcionalDesde: '2026-12-28' })).not.toBeNull()
})

test('la extensión sólo cuenta si es posterior al último día', () => {
  expect(ultimoDiaEfectivo(DIC, '2027-01-05')).toBe('2027-01-05')
  expect(ultimoDiaEfectivo(DIC, '2026-12-01')).toBe('2026-12-27')
  expect(ultimoDiaEfectivo(DIC, null)).toBe('2026-12-27')
})

test('cumplimiento por vigencia: la cuota 1 opcional no se exige y la extensión cuenta pagos tardíos', () => {
  // Primera cuota el 24-dic (dentro de la vigencia), 3 cuotas de 100.000.
  const plan = { fechaPago: '2026-12-24', numeroCuotas: 3, valorCuota: 100000, pagoInscripcion: 0, totalPlan: 300000 }
  const pagoTardio = [{ _id: 'a', numCuota: 1, fechaPago: '2026-12-30', valorPagado: 100000, descuento: 0, validado: true }]
  const exigida = cumplimientoDelPeriodo(plan, [], { inicio: DIC.primerDia, fin: DIC.ultimoDia })!
  expect(exigida.mesEsperado).toBe(100000)
  expect(cumplimientoDelPeriodo(plan, [], { inicio: DIC.primerDia, fin: DIC.ultimoDia, cuotaUnoOpcional: true })).toBeNull()
  // Pagó el 30-dic: sin extensión no cuenta; con extensión hasta el 5-ene sí.
  expect(cumplimientoDelPeriodo(plan, pagoTardio, { inicio: DIC.primerDia, fin: DIC.ultimoDia })!.mesVerificado).toBe(0)
  expect(cumplimientoDelPeriodo(plan, pagoTardio, { inicio: DIC.primerDia, fin: DIC.ultimoDia, finPagos: '2027-01-05' })!.mesVerificado).toBe(100000)
})
