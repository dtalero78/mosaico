import { test, expect } from '@playwright/test';
import {
  fechasDeHorario, horariosSugeridos, grupoDeCursos, vigenteDesde, lunesDe,
  intervalosSeSolapan, minutosLocales,
} from '../../src/lib/talleres-temporada';

const MAR = 2, MIE = 3, JUE = 4;

test('24 eventos por grupo y 12 si se quitan 3 horarios', () => {
  for (const g of ['MENORES', 'ADULTOS'] as const) {
    const hs = horariosSugeridos(g);
    expect(hs).toHaveLength(6);
    const total = hs.flatMap(h => fechasDeHorario({ inicio: '2027-01-05', diaSemana: h.diaSemana })).length;
    expect(total).toBe(24);
    const doce = hs.slice(0, 3).flatMap(h => fechasDeHorario({ inicio: '2027-01-05', diaSemana: h.diaSemana })).length;
    expect(doce).toBe(12);
  }
});

test('martes con inicio el martes 05/01/2027', () => {
  expect(fechasDeHorario({ inicio: '2027-01-05', diaSemana: MAR })).toEqual(['2027-01-05', '2027-01-12', '2027-01-19', '2027-01-26']);
});

test('martes con inicio el miércoles 06/01/2027', () => {
  expect(fechasDeHorario({ inicio: '2027-01-06', diaSemana: MAR })).toEqual(['2027-01-12', '2027-01-19', '2027-01-26', '2027-02-02']);
});

test('inicio jueves 07/01/2027: los jueves empiezan el 7 y los martes el 12', () => {
  expect(fechasDeHorario({ inicio: '2027-01-07', diaSemana: JUE })[0]).toBe('2027-01-07');
  expect(fechasDeHorario({ inicio: '2027-01-07', diaSemana: MAR })[0]).toBe('2027-01-12');
});

test('un día suspendido se salta y el evento se corre al final', () => {
  const sinClase = (f: string) => f === '2027-01-12';
  expect(fechasDeHorario({ inicio: '2027-01-05', diaSemana: MAR, sinClase })).toEqual(['2027-01-05', '2027-01-19', '2027-01-26', '2027-02-02']);
});

test('inicio en festivo: empieza en el primer día válido', () => {
  const sinClase = (f: string) => f === '2027-01-05';
  expect(fechasDeHorario({ inicio: '2027-01-05', diaSemana: MAR, sinClase })[0]).toBe('2027-01-12');
});

test('no se mezclan grupos ni se admite IMPULSA', () => {
  expect(grupoDeCursos(['YOJI', 'OKINA'])).toEqual({ grupo: 'MENORES' });
  expect(grupoDeCursos(['DANSHI', 'SENPAI'])).toEqual({ grupo: 'ADULTOS' });
  expect('error' in grupoDeCursos(['YOJI', 'SENPAI'])).toBe(true);
  expect('error' in grupoDeCursos(['IMPULSA'])).toBe(true);
  expect('error' in grupoDeCursos([])).toBe(true);
});

test('vigencia desde el lunes siguiente (taller con inicio el 05/01/2027)', () => {
  expect(vigenteDesde('2027-01-13')).toBe('2027-01-18'); // miércoles → lunes 18
  expect(vigenteDesde('2027-01-18')).toBe('2027-01-25'); // un lunes → el lunes siguiente
  expect(vigenteDesde('2027-01-25')).toBe('2027-02-01');
  expect(vigenteDesde('2027-01-17')).toBe('2027-01-18'); // domingo
  expect(lunesDe('2027-01-17')).toBe('2027-01-11');
});

test('cruce de guía por solape real: 18:30 vs 19:00 choca; 18:30 vs 20:00 no', () => {
  const f = '2027-01-05';
  const a = minutosLocales(f, '18:30');
  expect(intervalosSeSolapan(a, 60, minutosLocales(f, '19:00'), 60)).toBe(true);
  expect(intervalosSeSolapan(a, 60, minutosLocales(f, '20:00'), 60)).toBe(false);
  expect(intervalosSeSolapan(minutosLocales(f, '10:30'), 60, a, 60)).toBe(false);
  expect(intervalosSeSolapan(a, 60, minutosLocales(f, '19:30'), 60)).toBe(false); // terminar justo no choca
});
