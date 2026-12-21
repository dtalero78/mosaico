import { test, expect } from '@playwright/test';
import { elegirCuentaLogin } from '../../src/lib/elegir-cuenta-login';

const cuenta = (id: string, p: Partial<{ claveOk: boolean; activo: boolean; vencido: boolean; rol: string }> = {}) => ({
  id, claveOk: false, activo: true, vencido: false, rol: 'ESTUDIANTE', ...p,
});
const entra = (cuentas: ReturnType<typeof cuenta>[]) => {
  const r = elegirCuentaLogin(cuentas);
  return r.tipo === 'ENTRA' ? r.cuenta.id : r.tipo;
};

test.describe('login con un correo de varias cuentas', () => {
  test('entra a la activa de la clave tecleada, aunque la bloqueada venga primero', () => {
    expect(entra([cuenta('vieja', { activo: false }), cuenta('nueva', { claveOk: true })])).toBe('nueva');
  });

  test('cada hermano entra con su clave', () => {
    expect(entra([cuenta('a'), cuenta('b', { claveOk: true })])).toBe('b');
  });

  test('la misma clave en una bloqueada y una activa: entra la activa', () => {
    expect(entra([cuenta('vieja', { activo: false, claveOk: true }), cuenta('nueva', { claveOk: true })])).toBe('nueva');
  });

  test('clave de la cuenta bloqueada: se avisa el bloqueo', () => {
    expect(entra([cuenta('a'), cuenta('b', { claveOk: true, activo: false })])).toBe('BLOCKED');
  });

  test('clave errada habiendo una cuenta que puede entrar: credenciales inválidas', () => {
    expect(entra([cuenta('a', { activo: false }), cuenta('b')])).toBe('INVALIDA');
  });

  test('una sola cuenta conserva los avisos de siempre', () => {
    expect(entra([cuenta('a', { activo: false })])).toBe('BLOCKED');
    expect(entra([cuenta('a', { activo: false, vencido: true })])).toBe('EXPIRED');
    expect(entra([cuenta('a', { claveOk: true, vencido: true })])).toBe('EXPIRED');
    expect(entra([])).toBe('INVALIDA');
  });

  test('el contrato vencido no frena a quien no es estudiante', () => {
    expect(entra([cuenta('a', { claveOk: true, vencido: true, rol: 'GUIA' })])).toBe('a');
  });
});
