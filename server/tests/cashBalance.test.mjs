// Unit tests of the official cash formula (services/cashSession.js) — pure functions, no DB.
import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateCashBalance, calculateExpectedClosingBalance, closingState } from '../src/services/cashSession.js';

test('Caso 1: saldo inicial + ventas', () => {
  assert.equal(calculateExpectedClosingBalance({ saldo_inicial: 10000, ventas_efectivo: 50000 }), 60000);
});
test('Caso 2: saldo inicial + ventas − gastos', () => {
  assert.equal(calculateExpectedClosingBalance({ saldo_inicial: 10000, ventas_efectivo: 50000, gastos: 8000 }), 52000);
});
test('Caso 3: saldo inicial + ingresos − gastos', () => {
  assert.equal(calculateExpectedClosingBalance({ saldo_inicial: 10000, ingresos: 5000, gastos: 8000 }), 7000);
});
test('Caso 4: saldo inicial + ventas + ingresos − gastos − retiros (ejemplo oficial = 50.000)', () => {
  const b = calculateCashBalance({ saldo_inicial: 10000, ventas_efectivo: 50000, ingresos: 5000, gastos: 8000, retiros: 7000 });
  assert.equal(b.saldo_esperado, 50000);
  assert.equal(b.diferencia, null, 'sin conteo no hay diferencia');
  assert.equal(b.estado_cierre, null);
});
test('Caso 5: diferencia positiva → sobrante', () => {
  const b = calculateCashBalance({ saldo_inicial: 10000, ventas_efectivo: 50000, ingresos: 5000, gastos: 8000, retiros: 7000 }, 50250);
  assert.equal(b.diferencia, 250); assert.equal(b.estado_cierre, 'SOBRANTE');
});
test('Caso 6: diferencia negativa → faltante', () => {
  const b = calculateCashBalance({ saldo_inicial: 10000, ventas_efectivo: 50000, ingresos: 5000, gastos: 8000, retiros: 7000 }, 49900.5);
  assert.equal(b.diferencia, -99.5); assert.equal(b.estado_cierre, 'FALTANTE');
});
test('Caso 7: diferencia cero → cierre cuadrado (también con decimales)', () => {
  const b = calculateCashBalance({ saldo_inicial: '0.10', ventas_efectivo: '0.20' }, 0.3);
  assert.equal(b.saldo_esperado, 0.3); assert.equal(b.diferencia, 0); assert.equal(b.estado_cierre, 'CUADRADO');
  assert.equal(closingState(0), 'CUADRADO');
});
test('El saldo inicial nunca se ignora y los valores vacíos cuentan como 0', () => {
  assert.equal(calculateExpectedClosingBalance({ saldo_inicial: 10000 }), 10000);
  assert.equal(calculateExpectedClosingBalance({ saldo_inicial: null, ventas_efectivo: undefined }), 0);
});
