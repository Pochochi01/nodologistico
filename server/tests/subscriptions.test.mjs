// Unit tests: subscription periods/states, access block, token encryption and webhook signature. No database.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { accessBlock, computeState, periodsUntil } from '../src/services/subscriptions.js';

process.env.JWT_SECRET ||= 'unit-test-secret';
const mp = await import('../src/services/mercadopago.js');

const sub = (o = {}) => ({ fecha_inicio: '2026-10-15', dia_vencimiento: 10, dias_gracia: 0, estado: 'ACTIVA', ...o });
const per = (vencimiento, importe, pagado = 0, estado = 'PENDIENTE') => ({ vencimiento, importe, pagado, estado });

test('Períodos: uno por mes desde el inicio; el primer vencimiento no es anterior al inicio', () => {
  assert.deepEqual(periodsUntil(sub(), '2026-12-23'), [
    { periodo: '2026-10', vencimiento: '2026-10-15' },
    { periodo: '2026-11', vencimiento: '2026-11-10' },
    { periodo: '2026-12', vencimiento: '2026-12-10' },
  ]);
  assert.deepEqual(periodsUntil(sub({ fecha_inicio: '2026-11-30', dia_vencimiento: 5 }), '2027-01-02').map((p) => p.periodo), ['2026-11', '2026-12', '2027-01'], 'cruza el año');
  assert.deepEqual(periodsUntil(sub({ fecha_inicio: '2027-02-01' }), '2026-12-23'), [], 'inicio futuro: nada facturado');
});

test('Estado: al día, pendiente dentro del plazo, vencida, días de gracia y estados manuales', () => {
  assert.equal(computeState(sub(), [per('2026-12-10', 100, 100, 'PAGADO')], '2026-12-23'), 'ACTIVA');
  assert.equal(computeState(sub(), [per('2026-12-28', 100)], '2026-12-23'), 'PENDIENTE_PAGO');
  assert.equal(computeState(sub(), [per('2026-12-10', 100)], '2026-12-10'), 'PENDIENTE_PAGO', 'el día del vencimiento todavía no vence');
  assert.equal(computeState(sub(), [per('2026-12-10', 100)], '2026-12-11'), 'VENCIDA');
  assert.equal(computeState(sub({ dias_gracia: 5 }), [per('2026-12-10', 100)], '2026-12-15'), 'PENDIENTE_PAGO', 'dentro de la gracia');
  assert.equal(computeState(sub({ dias_gracia: 5 }), [per('2026-12-10', 100)], '2026-12-16'), 'VENCIDA');
  assert.equal(computeState(sub(), [per('2026-12-10', 100, 60)], '2026-12-23'), 'VENCIDA', 'pago parcial no alcanza');
  assert.equal(computeState(sub(), [per('2026-12-10', 100, 0, 'BONIFICADO')], '2026-12-23'), 'ACTIVA');
  assert.equal(computeState(sub({ estado: 'SUSPENDIDA' }), [], '2026-12-23'), 'SUSPENDIDA', 'manual: no cambia solo');
  assert.equal(computeState(sub({ estado: 'CANCELADA' }), [per('2026-01-01', 1)], '2026-12-23'), 'CANCELADA');
});

test('Bloqueo de acceso: inactivo (sin atribuir deuda), deuda, suspensión; sin suscripción no bloquea', () => {
  assert.equal(accessBlock(0, 'ACTIVA'), 'INACTIVO');
  assert.equal(accessBlock(0, 'VENCIDA'), 'INACTIVO', 'la baja administrativa se informa como tal');
  assert.equal(accessBlock(1, 'VENCIDA'), 'DEUDA');
  assert.equal(accessBlock(1, 'SUSPENDIDA'), 'SUSPENDIDA');
  assert.equal(accessBlock(1, 'CANCELADA'), 'CANCELADA');
  assert.equal(accessBlock(1, 'PENDIENTE_PAGO'), null);
  assert.equal(accessBlock(1, null), null);
});

test('Tokens de Mercado Pago cifrados (AES-256-GCM): ida y vuelta, alterados rechazados, enmascarado', () => {
  const blob = mp.encrypt('APP_USR-1234567890-secret');
  assert.ok(blob.startsWith('v1:') && !blob.includes('APP_USR'));
  assert.equal(mp.decrypt(blob), 'APP_USR-1234567890-secret');
  const parts = blob.split(':'); parts[3] = Buffer.from('otro').toString('base64');
  assert.throws(() => mp.decrypt(parts.join(':')));
  assert.equal(mp.mask('APP_USR-1234567890-secret'), 'APP_USR-…cret');
});

test('Firma de webhook: válida, alterada, sin secreto configurado', () => {
  process.env.MP_WEBHOOK_SECRET = 'whsec';
  const ts = '1742505638683';
  const v1 = crypto.createHmac('sha256', 'whsec').update(`id:123;request-id:abc;ts:${ts};`).digest('hex');
  assert.equal(mp.verifySignature({ 'x-signature': `ts=${ts},v1=${v1}`, 'x-request-id': 'abc' }, '123'), true);
  assert.equal(mp.verifySignature({ 'x-signature': `ts=${ts},v1=${v1}`, 'x-request-id': 'abc' }, '124'), false);
  assert.equal(mp.verifySignature({ 'x-request-id': 'abc' }, '123'), false);
  delete process.env.MP_WEBHOOK_SECRET;
  assert.equal(mp.verifySignature({}, '123'), null);
});
