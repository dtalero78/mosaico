import { test, expect } from '@playwright/test'
import {
  corteConfirmacion, estadoConfirmacion, puedeConfirmar,
  puedeConfirmarAlumno, debeCancelarse, plazosSemana, solicitudAbierta, adicionAbierta,
  viernesDelCiclo, fmtCorte,
  HORAS_NIVELACION, esHoraNivelacionValida,
  DURACIONES_NIVELACION, DURACION_NIVELACION_MIN, DURACION_NIVELACION_MAX,
  esDuracionNivelacionValida, etiquetaDuracionNivelacion,
} from '../../src/lib/nivelacion-confirmacion'

/**
 * Ciclo semanal sábado → viernes (hora de Chile). Cortes: miércoles 12:00
 * (solicitar), jueves 12:00 (adicionar), viernes 12:00 (confirmar / cancelar).
 * Los instantes van en UTC; en diciembre Chile está en UTC-3.
 */

test('el viernes del ciclo: lunes a viernes, su viernes; sábado y domingo, el siguiente', () => {
  expect(viernesDelCiclo('2026-12-07')).toBe('2026-12-11') // lunes
  expect(viernesDelCiclo('2026-12-11')).toBe('2026-12-11') // viernes
  expect(viernesDelCiclo('2026-12-12')).toBe('2026-12-18') // sábado
  expect(viernesDelCiclo('2026-12-13')).toBe('2026-12-18') // domingo
  expect(viernesDelCiclo('2026-12-28')).toBe('2027-01-01') // cruza de año
})

test('los cortes de la semana', () => {
  const p = plazosSemana(new Date('2026-12-07T13:00:00.000Z')) // lunes 10:00 Chile
  expect(p).toEqual({
    viernes: '2026-12-11',
    solicitar: '2026-12-09T12:00',
    adicionar: '2026-12-10T12:00',
    confirmar: '2026-12-11T12:00',
    reapertura: '2026-12-12T00:00',
  })
})

test('el guía solicita hasta el miércoles 12:00 y se reabre el sábado', () => {
  expect(solicitudAbierta(new Date('2026-12-09T14:59:00.000Z'))).toBe(true)  // mié 11:59
  expect(solicitudAbierta(new Date('2026-12-09T15:00:00.000Z'))).toBe(false) // mié 12:00
  expect(solicitudAbierta(new Date('2026-12-12T02:59:00.000Z'))).toBe(false) // vie 23:59
  expect(solicitudAbierta(new Date('2026-12-12T03:00:00.000Z'))).toBe(true)  // sáb 00:00
})

test('Servicio adiciona hasta el jueves 12:00', () => {
  expect(adicionAbierta(new Date('2026-12-10T14:59:00.000Z'))).toBe(true)  // jue 11:59
  expect(adicionAbierta(new Date('2026-12-10T15:00:00.000Z'))).toBe(false) // jue 12:00
  expect(adicionAbierta(new Date('2026-12-12T03:00:00.000Z'))).toBe(true)  // sáb 00:00
})

test('sin evento: se confirma hasta el viernes 12:00 del ciclo de la solicitud', () => {
  expect(corteConfirmacion({ fecha: '2026-12-07T13:00:00.000Z' })).toBe('2026-12-11T12:00')
  // Pedida el sábado: cuenta para el viernes siguiente.
  expect(corteConfirmacion({ fecha: '2026-12-12T03:30:00.000Z' })).toBe('2026-12-18T12:00')
  // Recuperada: el ciclo corre desde la recuperación.
  expect(corteConfirmacion({ fecha: '2026-12-01T13:00:00.000Z', recuperadaEn: '2026-12-14T13:00:00.000Z' }))
    .toBe('2026-12-18T12:00')
})

test('con evento: viernes 12:00 de su semana, o el inicio si es antes', () => {
  const det = { fecha: '2026-12-07T13:00:00.000Z' }
  expect(corteConfirmacion(det, '2026-12-11T22:00:00.000Z')).toBe('2026-12-11T12:00') // vie 19:00
  expect(corteConfirmacion(det, '2026-12-10T21:00:00.000Z')).toBe('2026-12-10T18:00') // jue 18:00
})

test('a las 12:00 del viernes nadie confirma (la regla de 3 horas ya no existe)', () => {
  const det = { fecha: '2026-12-07T13:00:00.000Z' }
  const evento = '2026-12-11T22:00:00.000Z' // vie 19:00
  expect(puedeConfirmar(det, new Date('2026-12-11T14:59:00.000Z'), evento)).toBe(true)  // 11:59
  expect(puedeConfirmar(det, new Date('2026-12-11T15:00:00.000Z'), evento)).toBe(false) // 12:00
  expect(estadoConfirmacion(det, new Date('2026-12-11T15:00:00.000Z'), evento)).toBe('vencida')
  expect(puedeConfirmarAlumno).toBe(puedeConfirmar)
})

test('el cron cancela al vencer el viernes 12:00 lo que no se confirmó', () => {
  const det = { fecha: '2026-12-07T13:00:00.000Z' }
  expect(debeCancelarse(det, new Date('2026-12-11T14:59:00.000Z'))).toBe(false)
  expect(debeCancelarse(det, new Date('2026-12-11T15:00:00.000Z'))).toBe(true)
})

test('una vez confirmada no vuelve a estar abierta ni se cancela', () => {
  const det = { fecha: '2026-12-07T13:00:00.000Z', confirmadoEn: '2026-12-08T12:00:00.000Z' }
  expect(estadoConfirmacion(det, new Date('2026-12-12T18:00:00.000Z'))).toBe('confirmada')
  expect(debeCancelarse(det, new Date('2026-12-12T18:00:00.000Z'))).toBe(false)
})

test('sin solicitud no hay nada que confirmar ni cancelar', () => {
  expect(estadoConfirmacion(null)).toBe('sin-solicitud')
  expect(estadoConfirmacion({})).toBe('sin-solicitud')
  expect(puedeConfirmar(null)).toBe(false)
  expect(debeCancelarse(null)).toBe(false)
})

test('fmtCorte', () => {
  expect(fmtCorte('2026-12-11T12:00')).toBe('vie 11-dic 12:00')
  expect(fmtCorte('')).toBe('')
})

test('las horas de nivelacion van de 17:00 a 20:30 cada media hora', () => {
  expect(HORAS_NIVELACION).toEqual([
    '17:00', '17:30', '18:00', '18:30', '19:00', '19:30', '20:00', '20:30',
  ])
})

test('solo se admiten horas del catalogo', () => {
  expect(esHoraNivelacionValida('17:00')).toBe(true)
  expect(esHoraNivelacionValida('20:30')).toBe(true)
  // Fuera de rango o fuera de la media hora: no se admiten.
  expect(esHoraNivelacionValida('16:30')).toBe(false)
  expect(esHoraNivelacionValida('21:00')).toBe(false)
  expect(esHoraNivelacionValida('18:15')).toBe(false)
  expect(esHoraNivelacionValida('5 pm')).toBe(false)
  expect(esHoraNivelacionValida('')).toBe(false)
  expect(esHoraNivelacionValida(null)).toBe(false)
})

test('la duracion sugerida va de 30 minutos a 1 hora', () => {
  expect(DURACION_NIVELACION_MIN).toBe(30)
  expect(DURACION_NIVELACION_MAX).toBe(60)
  expect(DURACIONES_NIVELACION[0]).toBe(DURACION_NIVELACION_MIN)
  expect(DURACIONES_NIVELACION[DURACIONES_NIVELACION.length - 1]).toBe(DURACION_NIVELACION_MAX)
  // Todo el catálogo cae dentro del rango.
  for (const d of DURACIONES_NIVELACION) {
    expect(d).toBeGreaterThanOrEqual(DURACION_NIVELACION_MIN)
    expect(d).toBeLessThanOrEqual(DURACION_NIVELACION_MAX)
  }
})

test('solo se admiten duraciones del catalogo', () => {
  expect(esDuracionNivelacionValida(30)).toBe(true)
  expect(esDuracionNivelacionValida(45)).toBe(true)
  expect(esDuracionNivelacionValida(60)).toBe(true)
  // Fuera del rango o fuera del catálogo: no se admiten.
  expect(esDuracionNivelacionValida(15)).toBe(false)
  expect(esDuracionNivelacionValida(90)).toBe(false)
  expect(esDuracionNivelacionValida(40)).toBe(false)
  // El endpoint convierte a número ANTES de validar: el texto crudo no pasa.
  expect(esDuracionNivelacionValida('45')).toBe(false)
  expect(esDuracionNivelacionValida(NaN)).toBe(false)
  expect(esDuracionNivelacionValida(null)).toBe(false)
  expect(esDuracionNivelacionValida(undefined)).toBe(false)
})

test('la etiqueta de la duracion dice "1 hora" en el tope y minutos en el resto', () => {
  expect(etiquetaDuracionNivelacion(30)).toBe('30 min')
  expect(etiquetaDuracionNivelacion(45)).toBe('45 min')
  expect(etiquetaDuracionNivelacion(60)).toBe('1 hora')
  // Las solicitudes anteriores a sep-2026 no traen duración: cadena vacía, no "0 min".
  expect(etiquetaDuracionNivelacion(null)).toBe('')
  expect(etiquetaDuracionNivelacion(undefined)).toBe('')
})
