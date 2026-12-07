import { test, expect } from '@playwright/test'
import { eventoEnAlcance, motivoFueraDeAlcance } from '../../src/lib/alcance-evento'

/**
 * ¿Un taller/olimpiada del calendario es para este alumno? Misma regla que la
 * consulta de la lista; la aplica el servidor al agendar.
 */
const AGATHA = { campaign: 'JUNIO082026M', curso: 'KODOMO', salon: '06' }

test('caso real: taller de AGOSTO · KODOMO no es para una alumna de JUNIO · KODOMO', () => {
  const taller = { campaign: 'AGOSTO172026M', curso: 'KODOMO', salon: 'Todos' }
  expect(motivoFueraDeAlcance(taller, AGATHA)).toBe('es de la campaña AGOSTO172026M')
})

test('el comodín "Todos" (o vacío) abre cada dimensión', () => {
  expect(eventoEnAlcance({ campaign: 'Todos', curso: 'Todos', salon: 'Todos' }, AGATHA)).toBe(true)
  expect(eventoEnAlcance({ campaign: '', curso: null, salon: undefined }, AGATHA)).toBe(true)
  expect(eventoEnAlcance({ campaign: 'JUNIO082026M', curso: 'KODOMO', salon: 'Todos' }, AGATHA)).toBe(true)
})

test('compara sin mayúsculas ni espacios de más', () => {
  expect(eventoEnAlcance({ campaign: ' junio082026m ', curso: 'kodomo', salon: '06' }, AGATHA)).toBe(true)
})

test('el salón puede ser una lista', () => {
  expect(eventoEnAlcance({ campaign: 'JUNIO082026M', curso: 'KODOMO', salon: '01, 06' }, AGATHA)).toBe(true)
  expect(motivoFueraDeAlcance({ campaign: 'JUNIO082026M', curso: 'KODOMO', salon: '01, 03' }, AGATHA)).toBe('es del salón 01, 03')
})

test('otro curso se rechaza', () => {
  expect(motivoFueraDeAlcance({ campaign: 'Todos', curso: 'YOJI', salon: 'Todos' }, AGATHA)).toBe('es del curso YOJI')
})

test('si al alumno le falta un dato, esa dimensión no lo restringe (igual que la lista)', () => {
  expect(eventoEnAlcance({ campaign: 'AGOSTO172026M', curso: 'KODOMO', salon: '06' }, { curso: 'KODOMO', salon: '06' })).toBe(true)
})

test('taller para VARIAS campañas: lo ve cada una de la lista y ninguna otra', () => {
  const taller = { campaign: 'AGOSTO172026M, JUNIO082026M', curso: 'KODOMO', salon: 'Todos', tipo: 'CLUB' }
  expect(eventoEnAlcance(taller, AGATHA)).toBe(true)
  expect(eventoEnAlcance(taller, { ...AGATHA, campaign: 'AGOSTO172026M' })).toBe(true)
  expect(eventoEnAlcance(taller, { ...AGATHA, campaign: 'ABRIL132026M' })).toBe(false)
})

test('DANSHI-SENPAI ve los talleres de DANSHI y de SENPAI abiertos a todos los salones', () => {
  const al = { campaign: 'DICIEMBRE072026M', curso: 'DANSHI-SENPAI', salon: '03' }
  expect(eventoEnAlcance({ campaign: 'Todos', curso: 'SENPAI', salon: 'Todos', tipo: 'CLUB' }, al)).toBe(true)
  expect(eventoEnAlcance({ campaign: 'Todos', curso: 'DANSHI', salon: 'Todos', tipo: 'CLUB' }, al)).toBe(true)
  // No otros cursos, ni un taller de SENPAI para un salón concreto, ni una olimpiada.
  expect(eventoEnAlcance({ campaign: 'Todos', curso: 'KODOMO', salon: 'Todos', tipo: 'CLUB' }, al)).toBe(false)
  expect(eventoEnAlcance({ campaign: 'Todos', curso: 'SENPAI', salon: '03', tipo: 'CLUB' }, al)).toBe(false)
  expect(eventoEnAlcance({ campaign: 'Todos', curso: 'SENPAI', salon: 'Todos', tipo: 'OLIMPIADA' }, al)).toBe(false)
  // Al revés no aplica: SENPAI no ve los talleres de DANSHI-SENPAI.
  expect(eventoEnAlcance({ campaign: 'Todos', curso: 'DANSHI-SENPAI', salon: 'Todos', tipo: 'CLUB' }, { curso: 'SENPAI', salon: '01' })).toBe(false)
})
