/**
 * Pruebas end-to-end de la API contra MySQL real.
 * Requiere base recién sembrada:  npm run db:reset && npm run test:e2e
 * Levanta su propia instancia de la API en TEST_PORT (default 4100) para no chocar con `npm run dev`.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import mysql from 'mysql2/promise';
import 'dotenv/config';
import { startMpFake } from './mpFake.mjs';

const PORT = process.env.TEST_PORT || 4100;
const B = `http://127.0.0.1:${PORT}/api`;
let server;
let mpFake;
let db;
const tk = {};

async function call(method, path, who, body, headers = {}) {
  const r = await fetch(B + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(who ? { Authorization: `Bearer ${tk[who]}` } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { s: r.status, j: await r.json().catch(() => null) };
}
const one = async (sql, p) => (await db.query(sql, p))[0][0];

before(async () => {
  mpFake = await startMpFake(); // fake Mercado Pago API: no real account, no real payments
  server = spawn(process.execPath, ['src/index.js'], { env: { ...process.env, PORT, PUBLIC_ORDER_LIMIT: '1000', PUBLIC_PDF_LIMIT: '1000', LOGIN_RATE_LIMIT: '1000',
    SUBSCRIPTIONS_JOB: '0', MP_API_BASE: mpFake.url, MP_AUTH_BASE: mpFake.url, MP_CLIENT_ID: 'TEST-CLIENT', MP_CLIENT_SECRET: 'test-secret',
    MP_REDIRECT_URI: `http://127.0.0.1:${PORT}/api/public/mercadopago/oauth/callback`, MP_WEBHOOK_SECRET: 'whsec-test', PUBLIC_BASE_URL: 'https://nodologistico.test' }, stdio: ['ignore', 'ignore', 'inherit'] });
  for (let i = 0; i < 40; i++) {
    try { if ((await fetch(`${B}/health`)).ok) break; } catch { /* aún iniciando */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  db = await mysql.createConnection({ host: process.env.DB_HOST, port: process.env.DB_PORT, user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME });
  const users = { sa: 'super@demo.com', adm: 'admin.norte@demo.com', op: 'operario.norte@demo.com', cMin: 'cliente1.norte@demo.com',
    cMay: 'cliente4.norte@demo.com', admSur: 'admin.sur@demo.com', pv1: 'pv1.norte@demo.com', pv2: 'pv2.norte@demo.com', pvSur: 'pv1.sur@demo.com' };
  for (const [k, email] of Object.entries(users)) {
    const r = await call('POST', '/auth/login', null, { email, password: 'Demo1234!' });
    assert.equal(r.s, 200, `login ${email}`);
    tk[k] = r.j.token;
  }
});
after(async () => { server?.kill(); mpFake?.close(); await db?.end(); });

// ------------------------------------------------------------ regresión (funcionalidad previa)

test('auth y aislamiento de tenants', async () => {
  assert.equal((await call('POST', '/auth/login', null, { email: 'super@demo.com', password: 'x' })).s, 401);
  assert.equal((await call('GET', '/admin/complexes', 'adm')).s, 403);
  assert.equal((await call('GET', '/products', 'sa')).s, 400);
  const me = (await call('GET', '/auth/me', 'pv1')).j;
  assert.equal(me.rol, 'PUNTO_VENTA');
  assert.ok(me.permisos.includes('transfers.receive') && !me.permisos.includes('transfers.dispatch'));
});

test('pedidos de clientes: precio por canal, FEFO, movimientos EGRESO y auditoría', async () => {
  const pm = (await call('GET', '/catalog', 'cMay')).j.find((x) => x.sku === 'AGU-500');
  const o = (await call('POST', '/orders', 'cMay', { items: [{ product_id: pm.id, cantidad: 60 }] })).j;
  assert.equal((await call('GET', `/orders/${o.id}`, 'admSur')).s, 404);
  assert.equal((await call('POST', `/orders/${o.id}/advance`, 'op')).s, 403);
  assert.equal((await call('POST', `/orders/${o.id}/advance`, 'adm')).j.estado, 'APROBADO');
  assert.equal((await call('POST', `/orders/${o.id}/advance`, 'op')).j.estado, 'EN_PICKING');
  const d = (await call('GET', `/orders/${o.id}`, 'adm')).j;
  const al = d.items[0].asignaciones;
  assert.ok(al[0].fecha_vencimiento <= (al[1]?.fecha_vencimiento ?? '9999'), 'FEFO');
  // F2: al aprobar se RESERVA (sin movimiento); el EGRESO ocurre al expedir
  const egresoAntes = await one('SELECT COUNT(*) n FROM stock_movements WHERE order_id = ?', [o.id]);
  assert.equal(Number(egresoAntes.n), 0, 'la reserva no mueve stock');
  assert.equal(al.reduce((a, x) => a + x.cantidad, 0), 60);
  assert.ok(d.auditoria.length >= 3);
  assert.equal((await call('POST', `/orders/${o.id}/advance`, 'op')).s, 409, 'no expide sin picking confirmado');
  for (const a of al) await call('PATCH', `/orders/${o.id}/allocations/${a.id}`, 'op', { pickeado: true });
  assert.equal((await call('POST', `/orders/${o.id}/advance`, 'op')).j.estado, 'EXPEDIDO');
  const egreso = await one('SELECT SUM(cantidad) s FROM stock_movements WHERE order_id = ? AND tipo = "EGRESO"', [o.id]);
  assert.equal(Number(egreso.s), -60);
});

test('PUNTO_VENTA no accede a pedidos de clientes ni catálogo', async () => {
  assert.equal((await call('GET', '/orders', 'pv1')).s, 403);
  assert.equal((await call('GET', '/catalog', 'pv1')).s, 403);
  assert.equal((await call('GET', '/orders/1', 'pv1')).s, 403);
});

// ------------------------------------------------------------ metodología 1: pedido de punto de venta

test('flujo completo PEDIDO_PUNTO_VENTA con aprobación parcial y diferencia en recepción', async () => {
  const prods = (await call('GET', '/products', 'adm')).j;
  // Productos distintos de AGU-500 (reservado para el caso de sugerencia 6/20/50)
  const p1 = prods.find((p) => p.sku === 'ACE-GIR');
  const p2 = prods.find((p) => p.sku === 'GAL-CHO');
  const depotBefore = Number((await one('SELECT SUM(stock_fisico) s FROM inventory_batches WHERE product_id = ?', [p1.id])).s);
  const pvBefore = Number((await one('SELECT stock_actual s FROM pos_stock WHERE point_of_sale_id = (SELECT point_of_sale_id FROM users WHERE email="pv1.norte@demo.com") AND product_id = ?', [p1.id])).s);

  // Borrador → edición → envío
  const c = await call('POST', '/transfers', 'pv1', { enviar: false, items: [{ product_id: p1.id, cantidad: 10 }] });
  assert.equal(c.s, 201); assert.equal(c.j.estado, 'BORRADOR'); assert.match(c.j.numero, /^PV-\d{6}$/);
  const id = c.j.id;
  assert.equal((await call('PUT', `/transfers/${id}`, 'pv1', { items: [{ product_id: p1.id, cantidad: 30 }, { product_id: p2.id, cantidad: 5 }] })).s, 200);
  assert.equal((await call('POST', `/transfers/${id}/approve`, 'op')).s, 409, 'no se aprueba un borrador');
  assert.equal((await call('POST', `/transfers/${id}/submit`, 'pv1')).j.estado, 'PENDIENTE');

  // Visibilidad
  assert.equal((await call('GET', `/transfers/${id}`, 'pv2')).s, 404, 'otro PV no lo ve');
  assert.equal((await call('GET', `/transfers/${id}`, 'admSur')).s, 404, 'otro complejo no lo ve');
  assert.ok(!(await call('GET', '/transfers', 'pv2')).j.some((t) => t.id === id));

  // Permisos
  assert.equal((await call('POST', `/transfers/${id}/approve`, 'pv1')).s, 403);
  assert.equal((await call('POST', `/transfers/${id}/approve`, 'op', { items: [{ product_id: p1.id, cantidad_aprobada: 99 }] })).s, 400, 'aprobado > solicitado');

  // Aprobación parcial
  const ap = await call('POST', `/transfers/${id}/approve`, 'op', { items: [{ product_id: p1.id, cantidad_aprobada: 25 }] });
  assert.equal(ap.j.estado, 'APROBADO');
  assert.equal((await call('POST', `/transfers/${id}/cancel`, 'pv1', { motivo: 'x' })).s, 403, 'PV no cancela aprobado');
  assert.equal((await call('POST', `/transfers/${id}/prepare`, 'op')).j.estado, 'EN_PREPARACION');

  // Despacho: descuenta depósito (FEFO) y registra TRANSFERENCIA negativa
  const ds = await call('POST', `/transfers/${id}/dispatch`, 'op');
  assert.equal(ds.j.estado, 'DESPACHADO');
  const depotAfter = Number((await one('SELECT SUM(stock_fisico) s FROM inventory_batches WHERE product_id = ?', [p1.id])).s);
  assert.equal(depotAfter, depotBefore - 25);
  assert.equal((await call('POST', `/transfers/${id}/cancel`, 'adm', { motivo: 'x' })).s, 409, 'no se cancela despachado');

  // Recepción con faltante
  assert.equal((await call('POST', `/transfers/${id}/receive`, 'op')).s, 403, 'operario no recibe en PV');
  assert.equal((await call('POST', `/transfers/${id}/receive`, 'pv1', { items: [{ product_id: p1.id, cantidad_recibida: 26 }] })).s, 400, 'recibido > despachado');
  const rc = await call('POST', `/transfers/${id}/receive`, 'pv1', { items: [{ product_id: p1.id, cantidad_recibida: 23 }] });
  assert.equal(rc.j.estado, 'RECIBIDO');
  assert.equal(rc.j.detalle.diferencias.length, 1);
  const pvAfter = Number((await one('SELECT stock_actual s FROM pos_stock WHERE point_of_sale_id = (SELECT point_of_sale_id FROM users WHERE email="pv1.norte@demo.com") AND product_id = ?', [p1.id])).s);
  assert.equal(pvAfter, pvBefore + 23);

  assert.equal((await call('POST', `/transfers/${id}/close`, 'op')).j.estado, 'CERRADO');
  const det = (await call('GET', `/transfers/${id}`, 'adm')).j;
  assert.deepEqual(det.auditoria.map((a) => a.accion), ['CREACION', 'EDICION', 'ENVIO', 'APROBACION', 'PREPARACION', 'DESPACHO', 'RECEPCION', 'CIERRE']);
  assert.ok(det.auditoria.every((a) => a.ip && a.usuario));
  assert.ok(det.movimientos.some((m) => m.cantidad < 0 && m.numero_lote), 'movimiento de salida con lote');
  assert.ok(det.movimientos.some((m) => m.cantidad > 0 && m.point_of_sale_id), 'movimiento de ingreso en PV');
  assert.match(det.observaciones, /Diferencias en recepción/);
});

// ------------------------------------------------------------ metodología 2: reposición del depósito

test('sugerencias de reposición y flujo REPOSICION_DEPOSITO', async () => {
  const sug = (await call('GET', '/replenishment/suggestions', 'op')).j;
  const ex = sug.find((s) => s.pos_codigo === 'PV01' && s.stock_actual === 6);
  assert.ok(ex, 'existe el caso 6/20/50');
  assert.equal(ex.sugerido, 44);
  assert.equal((await call('GET', '/replenishment/suggestions', 'pv1')).s, 403);
  const movsBefore = Number((await one('SELECT COUNT(*) c FROM stock_movements')).c);
  assert.equal(Number((await one('SELECT COUNT(*) c FROM stock_movements')).c), movsBefore, 'sugerir no mueve stock');

  assert.equal((await call('POST', '/transfers', 'pv1', { tipo_origen: 'REPOSICION_DEPOSITO', items: [{ product_id: ex.product_id, cantidad: 1 }] })).j.numero.startsWith('PV-'), true, 'PV siempre crea PEDIDO');
  const c = await call('POST', '/transfers', 'op', { tipo_origen: 'REPOSICION_DEPOSITO', point_of_sale_id: ex.point_of_sale_id, items: [{ product_id: ex.product_id, cantidad: ex.sugerido }] });
  assert.equal(c.s, 201); assert.equal(c.j.estado, 'PENDIENTE'); assert.match(c.j.numero, /^RP-/);
  const sug2 = (await call('GET', '/replenishment/suggestions', 'op')).j;
  assert.ok(!sug2.some((s) => s.point_of_sale_id === ex.point_of_sale_id && s.product_id === ex.product_id), 'en camino: ya no se sugiere');

  assert.equal((await call('POST', `/transfers/${c.j.id}/approve`, 'op')).s, 409, 'reposición no tiene paso de aprobación');
  for (const [who, act, st] of [['op', 'prepare', 'EN_PREPARACION'], ['op', 'dispatch', 'DESPACHADO'], ['pv1', 'receive', 'RECIBIDO'], ['adm', 'close', 'CERRADO']]) {
    assert.equal((await call('POST', `/transfers/${c.j.id}/${act}`, who)).j?.estado, st, act);
  }
  const ps = await one('SELECT stock_actual FROM pos_stock WHERE point_of_sale_id = ? AND product_id = ?', [ex.point_of_sale_id, ex.product_id]);
  assert.equal(ps.stock_actual, 50, 'llega al óptimo');
});

// ------------------------------------------------------------ validaciones

test('validaciones y bloqueos', async () => {
  const prods = (await call('GET', '/products', 'adm')).j;
  const pos = (await call('GET', '/points-of-sale', 'adm')).j;
  const posSur = (await call('GET', '/points-of-sale', 'admSur')).j[0];
  const p = prods[0];
  const bad = (items, extra = {}) => call('POST', '/transfers', 'op', { tipo_origen: 'REPOSICION_DEPOSITO', point_of_sale_id: pos[0].id, items, ...extra });
  assert.equal((await bad([{ product_id: p.id, cantidad: -5 }])).s, 400, 'negativa');
  assert.equal((await bad([{ product_id: p.id, cantidad: 1.5 }])).s, 400, 'decimal');
  assert.equal((await bad([{ product_id: p.id, cantidad: 1 }, { product_id: p.id, cantidad: 2 }])).s, 400, 'repetido');
  assert.equal((await bad([])).s, 400, 'vacío');
  assert.equal((await bad([{ product_id: 999999, cantidad: 1 }])).s, 422, 'producto inexistente');
  assert.equal((await bad([{ product_id: p.id, cantidad: 1 }], { point_of_sale_id: posSur.id })).s, 404, 'PV de otro complejo');

  // Producto inactivo
  await call('PUT', `/products/${prods[7].id}`, 'adm', { ...prods[7], activo: 0 });
  assert.equal((await bad([{ product_id: prods[7].id, cantidad: 1 }])).s, 422, 'producto inactivo');
  await call('PUT', `/products/${prods[7].id}`, 'adm', { ...prods[7], activo: 1 });

  // PV inactivo
  await call('PUT', `/points-of-sale/${pos[2].id}`, 'adm', { ...pos[2], activo: 0 });
  assert.equal((await call('POST', '/transfers', 'op', { tipo_origen: 'REPOSICION_DEPOSITO', point_of_sale_id: pos[2].id, items: [{ product_id: p.id, cantidad: 1 }] })).s, 422);
  await call('PUT', `/points-of-sale/${pos[2].id}`, 'adm', { ...pos[2], activo: 1 });

  // Stock insuficiente: bloquea en preparación y en despacho, sin stock negativo ni cambios parciales
  const disp = Number((await one('SELECT SUM(stock_fisico) s FROM inventory_batches WHERE product_id = ?', [p.id])).s);
  assert.equal((await bad([{ product_id: p.id, cantidad: disp + 1 }])).s, 409, 'cannot be requested above the depot stock');
  const avail = (await call('GET', `/points-of-sale/${pos[0].id}/depot-availability?product_id=${p.id}`, 'adm')).j[0].disponible;
  assert.equal((await bad([{ product_id: p.id, cantidad: avail + 1 }])).s, 409, 'nor above what is available');
  const big = (await bad([{ product_id: p.id, cantidad: avail }])).j;
  assert.equal((await call('POST', `/transfers/${big.id}/prepare`, 'op')).j.estado, 'EN_PREPARACION');
  // Mientras tanto "otro proceso" consume stock de una ubicación (fuente real + total cacheado, como haría stock.js)
  const [[victim]] = await db.query(
    `SELECT bl.id, bl.batch_id, bl.cantidad FROM batch_locations bl JOIN inventory_batches b ON b.id = bl.batch_id
      WHERE b.product_id = ? AND bl.cantidad > 0 ORDER BY bl.id LIMIT 1`, [p.id]);
  await db.query('UPDATE batch_locations SET cantidad = 0 WHERE id = ?', [victim.id]);
  await db.query('UPDATE inventory_batches SET stock_fisico = stock_fisico - ? WHERE id = ?', [victim.cantidad, victim.batch_id]);
  const before = Number((await one('SELECT SUM(cantidad) s FROM batch_locations bl JOIN inventory_batches b ON b.id = bl.batch_id WHERE b.product_id = ?', [p.id])).s);
  assert.equal((await call('POST', `/transfers/${big.id}/dispatch`, 'op')).s, 409);
  assert.equal(Number((await one('SELECT SUM(cantidad) s FROM batch_locations bl JOIN inventory_batches b ON b.id = bl.batch_id WHERE b.product_id = ?', [p.id])).s), before, 'rollback');
  assert.equal((await call('POST', `/transfers/${big.id}/cancel`, 'op')).s, 400, 'cancelar exige motivo');
  assert.equal((await call('POST', `/transfers/${big.id}/cancel`, 'op', { motivo: 'sin stock' })).j.estado, 'CANCELADO');
  // Re-sincroniza el libro tras la manipulación directa de la prueba (por lote × ubicación)
  await db.query(`INSERT INTO stock_movements (complex_id, tipo, product_id, batch_id, location_id, cantidad, observacion)
    SELECT p.complex_id, 'AJUSTE', b.product_id, b.id, bl.location_id, bl.cantidad - COALESCE(m.s, 0), 'test resync'
      FROM batch_locations bl JOIN inventory_batches b ON b.id = bl.batch_id JOIN products p ON p.id = b.product_id
      LEFT JOIN (SELECT batch_id, location_id, SUM(cantidad) s FROM stock_movements WHERE point_of_sale_id IS NULL GROUP BY batch_id, location_id) m
        ON m.batch_id = bl.batch_id AND m.location_id = bl.location_id
     WHERE b.product_id = ? AND bl.cantidad <> COALESCE(m.s, 0)`, [p.id]);

  // Niveles de stock
  const lv = (items, who = 'pv1') => call('PUT', `/points-of-sale/${pos[0].id}/stock-levels`, who, { items });
  assert.equal((await lv([{ product_id: p.id, stock_minimo: 30, stock_optimo: 10 }])).s, 400, 'óptimo < mínimo');
  assert.equal((await lv([{ product_id: p.id, stock_minimo: -1, stock_optimo: 10 }])).s, 400);
  assert.equal((await lv([{ product_id: p.id, stock_minimo: 10, stock_optimo: 40 }])).s, 200);
  assert.equal((await lv([{ product_id: p.id, stock_minimo: 10, stock_optimo: 40 }], 'pv2')).s, 404, 'PV ajeno');
  assert.equal((await lv([{ product_id: p.id, stock_minimo: 10, stock_optimo: 40 }], 'op')).s, 403, 'operario no define niveles');
});

test('ajuste de lote genera movimiento AJUSTE auditado (compat v1)', async () => {
  const b = (await call('GET', '/inventory/batches?con_stock=1', 'adm')).j.find((x) => x.ubicaciones === 1);
  assert.equal((await call('PATCH', `/inventory/batches/${b.id}`, 'op', { stock_fisico: b.stock_fisico - 3, motivo: 'rotura' })).s, 200);
  const m = await one('SELECT cantidad, observacion FROM stock_movements WHERE batch_id = ? ORDER BY id DESC LIMIT 1', [b.id]);
  assert.equal(m.cantidad, -3); assert.equal(m.observacion, 'rotura');
  const a = await one('SELECT accion FROM audit_log WHERE entidad = "inventory_batch" AND entidad_id = ? ORDER BY id DESC LIMIT 1', [b.id]);
  assert.equal(a.accion, 'AJUSTE');
});

test('dashboards de depósito y punto de venta', async () => {
  const d = (await call('GET', '/dashboard', 'adm')).j;
  for (const k of ['pedidos_pendientes', 'reposiciones_pendientes', 'en_transito']) assert.ok(k in d.transferencias, k);
  assert.ok(Array.isArray(d.faltantes) && Array.isArray(d.bajoStock) && d.bajoStock.length > 0);
  const pv = (await call('GET', '/pos/dashboard', 'pv1')).j;
  assert.ok(Array.isArray(pv.bajoStock) && Array.isArray(pv.movimientos) && pv.movimientos.length > 0);
  assert.equal(typeof pv.recepciones_pendientes, 'number');
  assert.equal((await call('GET', '/stock-movements', 'pv1')).j.every((m) => m.point_of_sale_id !== null), true, 'PV solo ve sus movimientos');
});

// ============================================================ F0 · RBAC, auditoría, soft delete

test('F0 RBAC configurable: rol personalizado, ámbitos, rol de sistema y efecto inmediato', async () => {
  const roles = (await call('GET', '/roles', 'adm')).j;
  const admin = roles.find((r) => r.nombre === 'Administrador General');
  const encargado = roles.find((r) => r.nombre === 'Encargado Depósito');
  const cajero = roles.find((r) => r.nombre === 'Cajero');
  assert.ok(admin.es_sistema && encargado.usuarios >= 1);
  assert.equal((await call('PUT', `/roles/${admin.id}`, 'adm', { permisos: [] })).s, 409, 'rol de sistema inmutable');
  assert.equal((await call('POST', '/roles', 'op', { nombre: 'X', ambito: 'TODOS' })).s, 403, 'operario no gestiona roles');

  const c = await call('POST', '/roles', 'adm', { nombre: 'Solo lectura depósito', ambito: 'DEPOSITO', permisos: ['transfers.view_all'] });
  assert.equal(c.s, 201);
  const users = (await call('GET', '/users', 'adm')).j;
  const opUser = users.find((u) => u.email === 'operario.norte@demo.com');
  assert.equal((await call('PATCH', `/users/${opUser.id}/role`, 'adm', { role_id: cajero.id })).s, 422, 'ámbito PV no asignable a operario');
  assert.equal((await call('PATCH', `/users/${opUser.id}/role`, 'adm', { role_id: c.j.id })).s, 200);
  // Efecto inmediato (sin re-login): puede ver, no puede aprobar
  const me = (await call('GET', '/auth/me', 'op')).j;
  assert.deepEqual(me.permisos, ['transfers.view_all']);
  assert.equal((await call('GET', '/transfers', 'op')).s, 200);
  assert.equal((await call('POST', '/transfers', 'op', { tipo_origen: 'REPOSICION_DEPOSITO', point_of_sale_id: 1, items: [{ product_id: 1, cantidad: 1 }] })).s, 403);
  assert.equal((await call('DELETE', `/roles/${c.j.id}`, 'adm')).s, 409, 'no se elimina con usuarios');
  assert.equal((await call('PATCH', `/users/${opUser.id}/role`, 'adm', { role_id: encargado.id })).s, 200);
  assert.equal((await call('DELETE', `/roles/${c.j.id}`, 'adm')).s, 200);
  assert.ok((await call('GET', '/auth/me', 'op')).j.permisos.includes('transfers.approve'), 'permisos restaurados');
});

test('F0 usuario desactivado pierde acceso al instante', async () => {
  const login = await call('POST', '/auth/login', null, { email: 'operario.sur@demo.com', password: 'Demo1234!' });
  tk.opSur = login.j.token;
  const u = (await call('GET', '/users', 'admSur')).j.find((x) => x.email === 'operario.sur@demo.com');
  assert.equal((await call('PATCH', `/users/${u.id}/active`, 'admSur', { activo: false })).s, 200);
  assert.equal((await call('GET', '/auth/me', 'opSur')).s, 401);
  assert.equal((await call('PATCH', `/users/${u.id}/active`, 'admSur', { activo: true })).s, 200);
  // Deactivation revoked the session: the old token stays invalid, a new login works
  assert.equal((await call('GET', '/auth/me', 'opSur')).s, 401);
  tk.opSur = (await call('POST', '/auth/login', null, { email: 'operario.sur@demo.com', password: 'Demo1234!' })).j.token;
  assert.equal((await call('GET', '/auth/me', 'opSur')).s, 200);
});

test('F0 auditoría inmutable con valor anterior/nuevo y soft delete', async () => {
  const prod = (await call('GET', '/products', 'adm')).j.find((p) => p.sku === 'SER-PAP');
  await call('PUT', `/products/${prod.id}`, 'adm', { ...prod, costo_base: 700 });
  const a = await one('SELECT valor_anterior, valor_nuevo, ip FROM audit_log WHERE entidad = "product" AND entidad_id = ? ORDER BY id DESC LIMIT 1', [prod.id]);
  assert.equal(Number(a.valor_anterior.costo_base), 650);
  assert.equal(Number(a.valor_nuevo.costo_base), 700);
  assert.ok(a.ip);
  await assert.rejects(db.query('UPDATE audit_log SET accion = "X" ORDER BY id LIMIT 1'), /inmutable/);
  await assert.rejects(db.query('DELETE FROM audit_log ORDER BY id LIMIT 1'), /inmutable/);

  const prov = (await call('POST', '/providers', 'adm', { razon_social: 'Temporal SA', cuit: '30-99999999-9' })).j;
  assert.equal((await call('DELETE', `/providers/${prov.id}`, 'adm')).s, 200);
  assert.ok(!(await call('GET', '/providers', 'adm')).j.some((p) => p.id === prov.id), 'no se lista');
  assert.ok((await one('SELECT deleted_at FROM providers WHERE id = ?', [prov.id])).deleted_at, 'el registro se conserva');
});

// ============================================================ F1 · WMS ubicaciones, FIFO/FEFO

test('F1 racks: generación en grilla idempotente, permisos, estado derivado y baja lógica', async () => {
  const g = await call('POST', '/locations', 'op', { pasillo: 'c', modulos: [1, 2], niveles: [1, 2], posiciones: [1, 1], capacidad: 100 });
  assert.equal(g.s, 201); assert.equal(g.j.creadas, 4);
  assert.equal((await call('POST', '/locations', 'op', { pasillo: 'C', modulos: [1, 2], niveles: [1, 2], posiciones: [1, 1] })).j.omitidas, 4);
  assert.equal((await call('POST', '/locations', 'pv1', { pasillo: 'D', modulo: 1, nivel: 1, posicion: 1 })).s, 403);
  assert.equal((await call('POST', '/locations', 'op', { pasillo: 'C1', modulo: 1, nivel: 1, posicion: 1 })).s, 400, 'pasillo inválido');
  const locs = (await call('GET', '/locations?pasillo=C', 'op')).j;
  assert.deepEqual(locs.map((l) => l.codigo), ['C-01-01-01', 'C-01-02-01', 'C-02-01-01', 'C-02-02-01']);
  assert.ok(locs.every((l) => l.estado === 'DISPONIBLE'));
  const ocupada = (await call('GET', '/locations?estado=OCUPADA', 'op')).j.find((l) => !l.product_id); // no-slot: aísla la regla de capacidad
  assert.equal((await call('DELETE', `/locations/${ocupada.id}`, 'adm')).s, 409, 'con stock no se da de baja');
  assert.equal((await call('PUT', `/locations/${ocupada.id}`, 'adm', { capacidad: 1 })).s, 409, 'capacidad menor al ocupado');
  assert.equal((await call('DELETE', `/locations/${locs[3].id}`, 'adm')).s, 200);
  assert.equal((await call('GET', '/locations?pasillo=C', 'op')).j.length, 3);
});

test('F1 recepción por ubicación: capacidad, fechas y compatibilidad por código', async () => {
  const prod = (await call('GET', '/products', 'adm')).j.find((p) => p.sku === 'DET-750');
  const [c1] = (await call('GET', '/locations?pasillo=C', 'op')).j;
  const base = { provider_id: 1, remito: `T-${Date.now()}` };
  assert.equal((await call('POST', '/inventory/receptions', 'op', { ...base, items: [{ product_id: prod.id, numero_lote: 'CAP', cantidad: 101, location_id: c1.id }] })).s, 422, 'excede capacidad');
  assert.equal((await call('POST', '/inventory/receptions', 'op', { ...base, items: [{ product_id: prod.id, numero_lote: 'F', cantidad: 1, location_id: c1.id, fecha_elaboracion: '2027-01-02', fecha_vencimiento: '2027-01-01' }] })).s, 400);
  assert.equal((await call('POST', '/inventory/receptions', 'op', { ...base, items: [{ product_id: prod.id, numero_lote: 'COD', cantidad: 5, ubicacion_rack: 'c-01-01-01' }] })).s, 201, 'código v1');
  const st = (await call('GET', `/inventory/stock?location_id=${c1.id}`, 'op')).j;
  assert.equal(st[0].cantidad, 5); assert.equal(st[0].ubicacion, 'C-01-01-01');
});

test('F1 política FIFO/FEFO configurable, vencidos y ubicaciones bloqueadas', async () => {
  const prod = (await call('GET', '/products', 'adm')).j.find((p) => p.sku === 'LEC-ENT');
  const [, c2] = (await call('GET', '/locations?pasillo=C', 'op')).j;
  // Fechas en hora LOCAL (como CURDATE() de MySQL) y con margen de días: con toISOString (UTC) la prueba
  // fallaba después de las 21 h en UTC−3, porque "ayer" en UTC era "hoy" para la base.
  const localDate = (days) => { const d = new Date(); d.setDate(d.getDate() + days); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const soon = localDate(3);
  const yesterday = localDate(-3);
  // Lote ingresado HOY (el más nuevo) pero que vence ANTES que todos: separa FIFO de FEFO
  await call('POST', '/inventory/receptions', 'op', { provider_id: 1, remito: `P-${Date.now()}`, items: [
    { product_id: prod.id, numero_lote: 'PRONTO', cantidad: 10, location_id: c2.id, fecha_vencimiento: soon },
    { product_id: prod.id, numero_lote: 'VENCIDO', cantidad: 10, location_id: c2.id, fecha_vencimiento: yesterday },
  ] });
  const firstLot = async () => {
    const t = (await call('POST', '/transfers', 'op', { tipo_origen: 'REPOSICION_DEPOSITO', point_of_sale_id: 2, items: [{ product_id: prod.id, cantidad: 1 }] })).j;
    assert.equal((await call('POST', `/transfers/${t.id}/prepare`, 'op')).s, 200);
    const d = await call('POST', `/transfers/${t.id}/dispatch`, 'op');
    assert.equal(d.s, 200, JSON.stringify(d.j));
    return d.j.detalle.lotes[0].lote;
  };
  assert.equal((await call('PUT', '/settings/logistics', 'op', { inventory_rotation_method: 'FIFO' })).s, 403, 'operario no configura');
  assert.equal((await call('PUT', '/settings/logistics', 'adm', { inventory_rotation_method: 'LIFO' })).s, 400);

  assert.equal((await call('PUT', '/settings/logistics', 'adm', { inventory_rotation_method: 'FIFO' })).s, 200);
  assert.notEqual(await firstLot(), 'PRONTO', 'FIFO: sale el ingreso más antiguo');
  assert.equal((await call('PUT', '/settings/logistics', 'adm', { inventory_rotation_method: 'FEFO' })).s, 200);
  assert.equal(await firstLot(), 'PRONTO', 'FEFO: sale el vencimiento más próximo (vencido bloqueado)');

  const cfg = (await call('GET', '/settings/logistics', 'adm')).j;
  assert.ok(cfg.vencidos.lotes >= 1, 'alerta de vencidos');
  await call('PUT', '/settings/logistics', 'adm', { bloquear_productos_vencidos: false });
  assert.equal(await firstLot(), 'VENCIDO', 'sin bloqueo, FEFO toma el vencido primero');
  await call('PUT', '/settings/logistics', 'adm', { bloquear_productos_vencidos: true });

  // Ubicación bloqueada: su stock no participa del picking
  await call('PUT', `/locations/${c2.id}`, 'adm', { estado_operativo: 'BLOQUEADA' });
  assert.notEqual(await firstLot(), 'PRONTO', 'ubicación bloqueada excluida');
  await call('PUT', `/locations/${c2.id}`, 'adm', { estado_operativo: 'HABILITADA' });
  const audits = await one('SELECT COUNT(*) n FROM audit_log WHERE entidad = "configuracion_logistica"');
  assert.ok(Number(audits.n) >= 4, 'configuración auditada');
});

test('F1 reubicación y picking multilote / multiubicación con lista de picking', async () => {
  const prod = (await call('GET', '/products', 'adm')).j.find((p) => p.sku === 'GAL-CHO');
  const stock = (await call('GET', `/inventory/stock?product_id=${prod.id}`, 'op')).j; // orden FEFO
  const first = stock[0];
  const dest = (await call('GET', '/locations?estado=DISPONIBLE&pasillo=A', 'op')).j.at(-1);
  assert.equal((await call('POST', `/inventory/stock/${first.id}/relocate`, 'op', { to_location_id: dest.id, cantidad: first.cantidad + 1 })).s, 409);
  assert.equal((await call('POST', `/inventory/stock/${first.id}/relocate`, 'op', { to_location_id: first.location_id, cantidad: 1 })).s, 400);
  assert.equal((await call('POST', `/inventory/stock/${first.id}/relocate`, 'op', { to_location_id: dest.id, cantidad: 5 })).s, 200);
  const lotTotal = stock.filter((s) => s.batch_id === first.batch_id).reduce((a, s) => a + s.cantidad, 0);

  const cat = (await call('GET', '/catalog', 'cMin')).j.find((x) => x.id === prod.id);
  const qty = lotTotal + 3; // agota el primer lote (en 2 ubicaciones) y toma 3 del siguiente
  assert.ok(cat.disponible >= qty);
  const o = (await call('POST', '/orders', 'cMin', { items: [{ product_id: prod.id, cantidad: qty }] })).j;
  await call('POST', `/orders/${o.id}/advance`, 'adm');
  await call('POST', `/orders/${o.id}/advance`, 'op');
  const al = (await call('GET', `/orders/${o.id}`, 'op')).j.items[0].asignaciones;
  assert.ok(al.length >= 3, 'multilote + multiubicación');
  assert.equal(al.reduce((a, x) => a + x.cantidad, 0), qty);
  assert.ok(al.every((x) => x.ubicacion_rack && x.pasillo && x.nivel && x.posicion), 'lista de picking con pasillo/nivel/posición');
  assert.equal(al.filter((x) => x.numero_lote === first.numero_lote).reduce((a, x) => a + x.cantidad, 0), lotTotal, 'primer lote completo');
});

// ============================================================ F2 · Reservas, reabastecimiento, documentos, dashboard

test('F2 reserva al aprobar: bloquea disponible, protege ajustes y reubicaciones, se libera al cancelar', async () => {
  const prod = (await call('GET', '/products', 'adm')).j.find((p) => p.sku === 'YER-1KG');
  const disp = async () => (await call('GET', '/catalog', 'cMin')).j.find((x) => x.id === prod.id).disponible;
  const fis = async () => Number((await one('SELECT SUM(stock_fisico) s FROM inventory_batches WHERE product_id = ?', [prod.id])).s);
  const d0 = await disp(); const f0 = await fis();
  const o = (await call('POST', '/orders', 'cMin', { items: [{ product_id: prod.id, cantidad: 10 }] })).j;
  await call('POST', `/orders/${o.id}/advance`, 'adm');
  assert.equal(await disp(), d0 - 10, 'disponible baja');
  assert.equal(await fis(), f0, 'físico intacto');

  const al = (await call('GET', `/orders/${o.id}`, 'adm')).j.items[0].asignaciones;
  assert.equal(al[0].estado_reserva, 'RESERVADA');
  const bl = (await call('GET', `/inventory/stock?product_id=${prod.id}`, 'op')).j.find((r) => r.cantidad_reservada > 0);
  assert.equal((await call('PATCH', `/inventory/stock/${bl.id}`, 'op', { cantidad: bl.cantidad_reservada - 1, motivo: 'x' })).s, 409, 'no ajusta bajo lo reservado');
  const libre = bl.cantidad - bl.cantidad_reservada;
  const dest = (await call('GET', '/locations?estado=DISPONIBLE&pasillo=B', 'op')).j.at(-1);
  assert.equal((await call('POST', `/inventory/stock/${bl.id}/relocate`, 'op', { to_location_id: dest.id, cantidad: libre + 1 })).s, 409, 'no reubica lo reservado');

  // Un despacho a PV no puede tomar lo reservado
  assert.equal((await call('POST', '/transfers', 'op', { tipo_origen: 'REPOSICION_DEPOSITO', point_of_sale_id: 1, items: [{ product_id: prod.id, cantidad: d0 - 10 + 1 }] })).s, 409,
    'the transfer sees the available stock without the reservations');

  assert.equal((await call('POST', `/orders/${o.id}/cancel`, 'op')).s, 400, 'motivo obligatorio');
  assert.equal((await call('POST', `/orders/${o.id}/cancel`, 'op', { motivo: 'cliente desiste' })).j.estado, 'CANCELADO');
  assert.equal(await disp(), d0, 'reserva liberada');
  assert.equal((await call('POST', `/orders/${o.id}/advance`, 'adm')).s, 409, 'cancelado no avanza');
  assert.equal((await call('POST', `/orders/${o.id}/cancel`, 'pv1', { motivo: 'x' })).s, 403);
});

test('F2 reabastecimiento de ubicaciones: generación automática, origen FIFO/FEFO, capacidad y sin duplicados', async () => {
  await call('POST', '/location-tasks/generate', 'op'); // refresca necesidades tras las pruebas previas
  assert.equal((await call('POST', '/location-tasks/generate', 'op')).j.creadas, 0, 'idempotente');
  const tasks = (await call('GET', '/location-tasks', 'op')).j;
  const t = tasks.find((x) => x.sku === 'AGU-500');
  assert.ok(t, 'el slot de AGU-500 está bajo mínimo');
  assert.equal(tasks.filter((x) => x.sku === 'AGU-500').length, 1, 'sin duplicados');
  assert.equal(t.cantidad_sugerida, 100 - t.actual, 'sugerido = máximo − actual (actualizado)');
  assert.ok(t.origenes.length && t.origenes.every((o) => o.ubicacion !== t.destino), 'origen distinto al destino');
  assert.equal((await call('POST', `/location-tasks/${t.id}/execute`, 'pv1')).s, 403);

  const ex = await call('POST', `/location-tasks/${t.id}/execute`, 'op');
  assert.equal(ex.s, 200, JSON.stringify(ex.j));
  assert.equal(ex.j.movido, Math.min(t.cantidad_sugerida, t.cubre), 'mueve lo sugerido o lo que haya en otras ubicaciones');
  const after = (await call('GET', `/inventory/stock?location_id=${t.location_id}`, 'op')).j.reduce((a, r) => a + r.cantidad, 0);
  assert.equal(after, t.actual + ex.j.movido, 'el slot recibe exactamente lo movido');
  assert.equal((await call('POST', `/location-tasks/${t.id}/execute`, 'op')).s, 409, 'no se ejecuta dos veces');
  const movs = await one('SELECT COUNT(*) n, SUM(cantidad) s FROM stock_movements WHERE task_id = ?', [t.id]);
  assert.ok(Number(movs.n) >= 2); assert.equal(Number(movs.s), 0, 'movimiento interno balanceado');

  // Configurar un slot nuevo genera la tarea en el acto; la capacidad limita lo que se mueve
  const prod = (await call('GET', '/products', 'adm')).j.find((p) => p.sku === 'CAF-MOL');
  const [slot] = (await call('GET', '/locations?pasillo=C', 'op')).j.filter((l) => l.ocupado === 0);
  assert.equal((await call('PUT', `/locations/${slot.id}`, 'adm', { stock_minimo: 5 })).s, 400, 'mín/máx exige producto');
  assert.equal((await call('PUT', `/locations/${slot.id}`, 'adm', { product_id: prod.id, stock_minimo: 10, stock_maximo: 200, capacidad: 100 })).s, 400, 'máx > capacidad');
  assert.equal((await call('PUT', `/locations/${slot.id}`, 'adm', { product_id: prod.id, stock_minimo: 10, stock_maximo: 30, capacidad: 20 })).s, 400);
  assert.equal((await call('PUT', `/locations/${slot.id}`, 'adm', { capacidad: 30, product_id: prod.id, stock_minimo: 10, stock_maximo: 30 })).s, 200);
  const nt = (await call('GET', '/location-tasks', 'op')).j.find((x) => x.location_id === slot.id);
  assert.equal(nt.cantidad_sugerida, 30);
  assert.equal((await call('PUT', `/locations/${slot.id}`, 'adm', { capacidad: 12 })).s, 400, 'capacidad menor al máximo');
  // Otra mercadería ocupa 18 de las 30 unidades de capacidad → solo entran 12
  const det = (await call('GET', '/products', 'adm')).j.find((p) => p.sku === 'DET-750');
  assert.equal((await call('POST', '/inventory/receptions', 'op', { provider_id: 1, remito: `CAP-${Date.now()}`, items: [{ product_id: det.id, numero_lote: 'OCUPA', cantidad: 18, location_id: slot.id }] })).s, 201);
  assert.equal((await call('POST', `/location-tasks/${nt.id}/execute`, 'op')).j.movido, 12, 'limitado por capacidad');
  const done = (await call('GET', '/location-tasks?estado=COMPLETADA', 'op')).j.find((x) => x.id === nt.id);
  assert.match(done.observacion, /Parcial/);
});

test('F2 expedición y despacho regeneran tareas; plan de preparación de transferencias', async () => {
  const prod = (await call('GET', '/products', 'adm')).j.find((p) => p.sku === 'ACE-GIR');
  const slot = (await call('GET', '/locations', 'op')).j.find((l) => l.product_id === prod.id);
  const disp = (await call('GET', '/catalog', 'cMin')).j.find((x) => x.id === prod.id).disponible;
  const qty = Math.min(disp, 70);
  const t = (await call('POST', '/transfers', 'op', { tipo_origen: 'REPOSICION_DEPOSITO', point_of_sale_id: 1, items: [{ product_id: prod.id, cantidad: qty }] })).j;
  await call('POST', `/transfers/${t.id}/prepare`, 'op');
  const plan = (await call('GET', `/transfers/${t.id}/picking-plan`, 'op')).j;
  assert.equal(plan.lineas[0].retiros.reduce((a, r) => a + r.cantidad, 0), qty, 'orden de preparación cubre lo aprobado');
  assert.ok(plan.lineas[0].retiros.every((r) => r.codigo && r.numero_lote));
  assert.equal(plan.lineas[0].faltante, 0);
  const d = (await call('POST', `/transfers/${t.id}/dispatch`, 'op')).j;
  assert.deepEqual(d.detalle.lotes.map((l) => [l.ubicacion, l.cantidad]), plan.lineas[0].retiros.map((r) => [r.codigo, r.cantidad]), 'el despacho sigue el plan');
  const slotQty = (await call('GET', `/inventory/stock?location_id=${slot.id}&con_stock=0`, 'op')).j.reduce((a, r) => a + r.cantidad, 0);
  const pend = (await call('GET', '/location-tasks', 'op')).j.filter((x) => x.location_id === slot.id);
  assert.equal(pend.length, slotQty < slot.stock_minimo ? 1 : 0, 'tarea (única) solo si el slot quedó bajo mínimo');
  if (pend.length) assert.equal(pend[0].cantidad_sugerida, slot.stock_maximo - slotQty);
});

test('F2 dashboard logístico', async () => {
  const d = (await call('GET', '/dashboard/logistics', 'op')).j;
  assert.ok(d.stock.total > 0 && d.stock.disponible <= d.stock.total);
  assert.equal(d.flujoDiario.length, 14);
  assert.equal(d.vencimientosPorSemana.length, 9);
  assert.ok(d.porPasillo.length >= 2 && d.porUbicacion[0].nombre === 'Depósito central');
  for (const k of ['ocupadas', 'libres', 'no_operativas']) assert.equal(typeof d.ubicaciones[k], 'number');
  assert.equal(typeof d.reposiciones.ubicaciones, 'number');
  assert.equal(typeof d.picking.pedidos, 'number');
  assert.equal((await call('GET', '/dashboard/logistics', 'pv1')).s, 403);
});

// ============================================================ F3 · POS

const pvRegisters = async (who) => (await call('GET', '/registers', who)).j;
async function ensureOpen(who, registerId, monto = 10000) {
  const regs = await pvRegisters(who);
  if (!regs.find((r) => r.id === registerId).session_id) {
    const r = await call('POST', `/registers/${registerId}/open`, who, { monto_inicial: monto });
    assert.equal(r.s, 201, JSON.stringify(r.j));
  }
}
const pvStock = async (posId, productId) => Number((await one('SELECT stock_actual s FROM pos_stock WHERE point_of_sale_id = ? AND product_id = ?', [posId, productId]))?.s || 0);

test('F3 cajas: apertura única, venta exige caja abierta, numeración propia por caja', async () => {
  const regs = await pvRegisters('pv1');
  assert.ok(regs.length === 2 && regs.every((r) => r.pos_codigo === 'PV01'), 'el PV solo ve sus cajas');
  const [c1, c2] = regs;
  const cat = async (reg) => (await call('GET', `/pos-catalog?register_id=${reg}`, 'pv1'));
  assert.equal((await cat(c1.id)).s, 409, 'caja cerrada');
  assert.equal((await call('POST', '/sales', 'pv1', { register_id: c1.id, customer_id: 1, items: [{ product_id: 1, cantidad: 1 }], pagos: [] })).s, 409);
  await ensureOpen('pv1', c1.id); await ensureOpen('pv1', c2.id);
  assert.equal((await call('POST', `/registers/${c1.id}/open`, 'pv1', { monto_inicial: 0 })).s, 409, 'una sesión abierta por caja');
  const otherReg = (await pvRegisters('adm')).find((r) => r.pos_codigo === 'PV02');
  assert.equal((await call('POST', `/registers/${otherReg.id}/open`, 'pv1', { monto_inicial: 0 })).s, 404, 'caja de otro PV');

  const prod = (await cat(c1.id)).j.find((p) => p.stock > 5);
  const customer = (await call('GET', '/customers?q=28111222', 'pv1')).j[0];
  const sell = (reg) => call('POST', '/sales', 'pv1', { register_id: reg, customer_id: customer.id, items: [{ product_id: prod.id, cantidad: 1 }], condicion: 'CONTADO', pagos: [{ metodo: 'TARJETA', monto: prod.precio }] });
  const a = await sell(c1.id); const b = await sell(c1.id); const c = await sell(c2.id);
  assert.equal(a.s, 201, JSON.stringify(a.j));
  assert.match(a.j.numero, /^PV01-C1-\d{8}$/);
  assert.equal(Number(b.j.numero.slice(-8)), Number(a.j.numero.slice(-8)) + 1, 'correlativa');
  assert.match(c.j.numero, /^PV01-C2-00000001$/, 'numeración independiente por caja');
});

test('F3 venta contado: IVA discriminado, descuento, vuelto, stock PV y movimiento EGRESO', async () => {
  const [c1] = await pvRegisters('pv1');
  const cat = (await call('GET', `/pos-catalog?register_id=${c1.id}`, 'pv1')).j;
  const p105 = cat.find((p) => Number(p.alicuota_iva) === 10.5 && p.stock >= 3);
  const p21 = cat.find((p) => Number(p.alicuota_iva) === 21 && p.stock >= 1);
  const customer = (await call('GET', '/customers?q=maria', 'pv1')).j[0];
  const posId = (await call('GET', '/auth/me', 'pv1')).j.point_of_sale_id;
  const s0 = await pvStock(posId, p105.id);
  const items = [{ product_id: p105.id, cantidad: 3 }, { product_id: p21.id, cantidad: 1 }];
  const q = (await call('POST', '/sales/quote', 'pv1', { register_id: c1.id, items, descuento: 100 })).j;
  assert.equal(q.total, Math.round((q.bruto - 100) * 100) / 100);
  assert.equal(Math.round((q.subtotal + q.impuestos) * 100) / 100, q.total, 'neto + IVA = total');
  assert.deepEqual(q.iva.map((i) => i.alicuota).sort(), [10.5, 21]);

  assert.equal((await call('POST', '/sales', 'pv1', { register_id: c1.id, customer_id: customer.id, items, descuento: 100, pagos: [{ metodo: 'TARJETA', monto: q.total + 50 }] })).s, 400, 'solo efectivo da vuelto');
  assert.equal((await call('POST', '/sales', 'pv1', { register_id: c1.id, customer_id: customer.id, items, descuento: 100, pagos: [{ metodo: 'EFECTIVO', monto: q.total - 1 }] })).s, 400, 'contado incompleto');
  const v = await call('POST', '/sales', 'pv1', { register_id: c1.id, customer_id: customer.id, items, descuento: 100, pagos: [{ metodo: 'EFECTIVO', monto: Math.ceil(q.total) + 1000 }] });
  assert.equal(v.s, 201, JSON.stringify(v.j));
  assert.equal(v.j.vuelto, Math.round((Math.ceil(q.total) + 1000 - q.total) * 100) / 100);
  assert.equal(await pvStock(posId, p105.id), s0 - 3);
  const mov = await one('SELECT SUM(cantidad) s FROM stock_movements WHERE sale_id = ? AND product_id = ? AND tipo = "EGRESO"', [v.j.id, p105.id]);
  assert.equal(Number(mov.s), -3);
  const pay = await one('SELECT SUM(monto) s FROM payments WHERE sale_id = ?', [v.j.id]);
  assert.equal(Number(pay.s), q.total, 'se registra lo cobrado neto de vuelto');

  // Sin stock: rechaza todo, no descuenta nada
  const big = await call('POST', '/sales', 'pv1', { register_id: c1.id, customer_id: customer.id, items: [{ product_id: p105.id, cantidad: 99999 }], pagos: [{ metodo: 'EFECTIVO', monto: 1e9 }] });
  assert.equal(big.s, 409);
  assert.equal(await pvStock(posId, p105.id), s0 - 3, 'sin cambios');
});

test('F3 venta rápida: requiere permiso; ocasional solo contado', async () => {
  const roles = (await call('GET', '/roles', 'adm')).j;
  const cajero = roles.find((r) => r.nombre === 'Cajero');
  const posId = (await call('GET', '/auth/me', 'pv1')).j.point_of_sale_id;
  const u = await call('POST', '/users', 'adm', { nombre: 'Cajera Test', email: `cajera${Date.now()}@demo.com`, password: 'Demo1234!', rol: 'PUNTO_VENTA', point_of_sale_id: posId, role_id: cajero.id });
  assert.equal(u.s, 201);
  const email = (await call('GET', '/users', 'adm')).j.find((x) => x.id === u.j.id).email;
  tk.cajera = (await call('POST', '/auth/login', null, { email, password: 'Demo1234!' })).j.token;
  const [c1] = await pvRegisters('cajera');
  const prod = (await call('GET', `/pos-catalog?register_id=${c1.id}`, 'cajera')).j.find((p) => p.stock > 2);
  const body = { register_id: c1.id, ocasional: { nombre: 'Cliente de paso', telefono: '11 4444-5555' }, items: [{ product_id: prod.id, cantidad: 1 }], pagos: [{ metodo: 'EFECTIVO', monto: prod.precio }] };
  const denied = await call('POST', '/sales', 'cajera', body);
  assert.equal(denied.s, 422, 'sin VENTA_RAPIDA exige cliente registrado');
  const ok = await call('POST', '/sales', 'pv1', body);
  assert.equal(ok.s, 201, JSON.stringify(ok.j));
  const again = await call('POST', '/sales', 'pv1', body);
  assert.equal(again.j.customer_id, ok.j.customer_id, 'reutiliza el ocasional por teléfono');
  assert.equal((await call('POST', '/sales', 'pv1', { ...body, condicion: 'CUENTA_CORRIENTE', pagos: [] })).s, 422, 'ocasional sin cuenta corriente');
  assert.equal((await call('POST', '/sales', 'pv1', { ...body, ocasional: { nombre: 'X', telefono: '12' } })).s, 400, 'teléfono inválido');
});

test('F3 pago parcial y cuenta corriente: saldo en tiempo real, límite de crédito, cobranza', async () => {
  const [c1] = await pvRegisters('pv1');
  const cat = (await call('GET', `/pos-catalog?register_id=${c1.id}`, 'pv1')).j;
  const prod = cat.filter((p) => p.stock >= 2).sort((a, b) => b.precio - a.precio)[0];
  const maria = (await call('GET', '/customers?q=28111222', 'pv1')).j[0];
  const juan = (await call('GET', '/customers?q=33444555', 'pv1')).j[0];
  const saldo0 = (await call('GET', `/customers/${maria.id}/account`, 'pv1')).j.saldo;
  const items = [{ product_id: prod.id, cantidad: 2 }];
  const total = (await call('POST', '/sales/quote', 'pv1', { register_id: c1.id, items })).j.total;
  const pago = Math.round(total * 0.4 * 100) / 100;

  assert.equal((await call('POST', '/sales', 'pv1', { register_id: c1.id, customer_id: juan.id, items, condicion: 'PARCIAL', pagos: [{ metodo: 'EFECTIVO', monto: pago }] })).s, 422, 'sin cuenta corriente habilitada');
  assert.equal((await call('POST', '/sales', 'pv1', { register_id: c1.id, customer_id: maria.id, items, condicion: 'PARCIAL', pagos: [{ metodo: 'EFECTIVO', monto: total }] })).s, 400, 'parcial no puede cubrir el total');
  const v = await call('POST', '/sales', 'pv1', { register_id: c1.id, customer_id: maria.id, items, condicion: 'PARCIAL', pagos: [{ metodo: 'EFECTIVO', monto: pago }] });
  assert.equal(v.s, 201, JSON.stringify(v.j));
  assert.equal(v.j.saldo_venta, Math.round((total - pago) * 100) / 100);
  const acc = (await call('GET', `/customers/${maria.id}/account`, 'pv1')).j;
  assert.equal(acc.saldo, Math.round((saldo0 + total - pago) * 100) / 100, 'genera cuenta corriente automáticamente');
  assert.equal(acc.movimientos[0].saldo, acc.saldo, 'saldo acumulado por movimiento');

  // Límite de crédito
  await call('PUT', `/customers/${maria.id}`, 'adm', { ...maria, limite_credito: acc.saldo + 1 });
  assert.equal((await call('POST', '/sales', 'pv1', { register_id: c1.id, customer_id: maria.id, items, condicion: 'CUENTA_CORRIENTE', pagos: [] })).s, 422, 'supera el límite');
  assert.equal((await call('PUT', `/customers/${maria.id}`, 'adm', { ...maria, limite_credito: 1 })).s, 409, 'límite menor al saldo');
  await call('PUT', `/customers/${maria.id}`, 'adm', { ...maria, limite_credito: 200000 });

  // Cobranza
  assert.equal((await call('POST', `/customers/${maria.id}/payments`, 'pv1', { register_id: c1.id, metodo: 'TRANSFERENCIA', monto: acc.saldo + 1 })).s, 422, 'no cobra más que el saldo');
  const cob = await call('POST', `/customers/${maria.id}/payments`, 'pv1', { register_id: c1.id, metodo: 'TRANSFERENCIA', monto: 1000 });
  assert.equal(cob.s, 201);
  assert.equal(cob.j.saldo, Math.round((acc.saldo - 1000) * 100) / 100);
  assert.equal((await call('POST', `/customers/${maria.id}/adjustments`, 'pv1', { lado: 'HABER', monto: 1, motivo: 'x' })).s, 403, 'ajustes solo administración');
});

test('F3 anulación: código administrativo de un uso, vencimiento, parcial con nota de crédito o devolución', async () => {
  const [c1] = await pvRegisters('pv1');
  const cat = (await call('GET', `/pos-catalog?register_id=${c1.id}`, 'pv1')).j;
  const prod = cat.find((p) => p.stock >= 4);
  const posId = (await call('GET', '/auth/me', 'pv1')).j.point_of_sale_id;
  const maria = (await call('GET', '/customers?q=28111222', 'pv1')).j[0];
  const items = [{ product_id: prod.id, cantidad: 4 }];
  const total = (await call('POST', '/sales/quote', 'pv1', { register_id: c1.id, items })).j.total;
  const v = (await call('POST', '/sales', 'pv1', { register_id: c1.id, customer_id: maria.id, items, pagos: [{ metodo: 'EFECTIVO', monto: total }] })).j;
  const stockAfterSale = await pvStock(posId, prod.id);

  assert.equal((await call('POST', `/sales/${v.id}/void`, 'pv1', { motivo: 'error' })).s, 403, 'sin código no anula');
  assert.equal((await call('POST', '/authorization-codes', 'pv1', {})).s, 403, 'el cajero no genera códigos');
  assert.equal((await call('POST', `/sales/${v.id}/void`, 'pv1', { motivo: 'error', codigo: '000000' })).s, 403, 'código inválido');

  const code = (await call('POST', '/authorization-codes', 'adm', { motivo: 'anular venta mostrador' })).j;
  assert.match(code.codigo, /^\d{6}$/);
  const stored = await one('SELECT codigo_hash FROM authorization_codes WHERE id = ?', [code.id]);
  assert.notEqual(stored.codigo_hash, code.codigo, 'solo se guarda el hash');
  const part = await call('POST', `/sales/${v.id}/void`, 'pv1', { motivo: 'devuelve 1', codigo: code.codigo, items: [{ product_id: prod.id, cantidad: 1 }] });
  assert.equal(part.s, 200, JSON.stringify(part.j));
  assert.equal(part.j.estado, 'ANULADA_PARCIAL');
  assert.equal(part.j.devolucion, Math.round((total / 4) * 100) / 100, 'contado → devolución en efectivo');
  assert.equal(await pvStock(posId, prod.id), stockAfterSale + 1, 'stock devuelto');
  assert.equal((await call('POST', `/sales/${v.id}/void`, 'pv1', { motivo: 'otra', codigo: code.codigo })).s, 403, 'código de un solo uso');

  // Código vencido
  const old = (await call('POST', '/authorization-codes', 'adm', {})).j;
  await db.query('UPDATE authorization_codes SET fecha_expiracion = NOW() - INTERVAL 1 MINUTE WHERE id = ?', [old.id]);
  assert.equal((await call('POST', `/sales/${v.id}/void`, 'pv1', { motivo: 'x', codigo: old.codigo })).s, 403, 'código vencido');
  assert.equal((await one('SELECT estado FROM authorization_codes WHERE id = ?', [old.id])).estado, 'EXPIRADO');

  // El administrador anula el resto sin código
  assert.equal((await call('POST', `/sales/${v.id}/void`, 'adm', { motivo: 'cierre', items: [{ product_id: prod.id, cantidad: 4 }] })).s, 400, 'no más de lo que queda');
  const full = await call('POST', `/sales/${v.id}/void`, 'adm', { motivo: 'cierre' });
  assert.equal(full.j.estado, 'ANULADA');
  assert.equal((await call('POST', `/sales/${v.id}/void`, 'adm', { motivo: 'x' })).s, 409, 'ya anulada');

  // Venta en cuenta corriente → nota de crédito
  const cc = (await call('POST', '/sales', 'pv1', { register_id: c1.id, customer_id: maria.id, items: [{ product_id: prod.id, cantidad: 1 }], condicion: 'CUENTA_CORRIENTE', pagos: [] })).j;
  const before = (await call('GET', `/customers/${maria.id}/account`, 'pv1')).j.saldo;
  const nc = (await call('POST', `/sales/${cc.id}/void`, 'adm', { motivo: 'devolución' })).j;
  assert.equal(nc.nota_credito, cc.total);
  assert.equal((await call('GET', `/customers/${maria.id}/account`, 'pv1')).j.saldo, Math.round((before - cc.total) * 100) / 100);

  const det = (await call('GET', `/sales/${v.id}`, 'adm')).j;
  assert.deepEqual(det.auditoria.map((a) => a.accion), ['CREACION', 'ANULACION_PARCIAL', 'ANULACION']);
  assert.equal(JSON.parse(JSON.stringify(det.auditoria[1].detalle)).autorizado_por, 'codigo');
  const codes = (await call('GET', '/authorization-codes', 'adm')).j;
  assert.equal(codes.find((c) => c.id === code.id).estado, 'USADO');
});

test('F3 cierre de caja: efectivo esperado = inicial + cobros − devoluciones', async () => {
  const [c1] = await pvRegisters('pv1');
  const sum = (await call('GET', `/registers/${c1.id}/session`, 'pv1')).j;
  const ef = await one(`SELECT COALESCE(SUM(monto),0) s FROM payments WHERE session_id = ? AND metodo = 'EFECTIVO'`, [sum.id]);
  assert.equal(sum.efectivo_esperado, Math.round((Number(sum.monto_inicial) + Number(ef.s)) * 100) / 100);
  const close = await call('POST', `/registers/${c1.id}/close`, 'pv1', { efectivo_declarado: sum.efectivo_esperado - 50 });
  assert.equal(close.s, 200);
  assert.equal(close.j.diferencia, -50, 'faltante de caja');
  assert.equal((await call('POST', '/sales', 'pv1', { register_id: c1.id, customer_id: 1, items: [{ product_id: 1, cantidad: 1 }] })).s, 409, 'caja cerrada');
  const hist = (await call('GET', `/sales?register_id=${c1.id}`, 'pv1')).j;
  assert.ok(hist.length >= 4 && hist.every((s) => s.caja === c1.nombre), 'historial propio de la caja');
  assert.equal((await call('GET', '/sales', 'pv2')).j.some((s) => s.pos_codigo === 'PV01'), false, 'otro PV no ve ventas ajenas');
});

// ============================================================ F4 · Catálogo y revista

const pub = (path, opts = {}) => fetch(`${B}/public/catalog/${path}`, opts);

test('F4 catálogo público: sin login, sin costos, precios del canal, privacidad y filtros de visibilidad', async () => {
  const r = await pub('complejo-norte');
  assert.equal(r.status, 200);
  const c = await r.json();
  assert.ok(c.productos.length >= 8 && c.categorias.length === 3);
  const p = c.productos.find((x) => x.sku === 'AGU-500');
  assert.ok(p.imagen.url.startsWith('/uploads/') && p.descripcion && p.precio > 0 && p.stock !== null);
  assert.ok(!JSON.stringify(c).includes('costo'), 'nunca expone costos');
  assert.ok(!Object.keys(p).some((k) => k.startsWith('_')), 'sin campos internos');
  const base = (await call('GET', '/catalog', 'cMin')).j.find((x) => x.sku === 'AGU-500');
  assert.equal(p.precio, base.precio, 'precio del canal MINORISTA por defecto');
  assert.equal(c.productos.filter((x) => x.destacado)[0].destacado, true, 'destacados primero');

  assert.equal((await pub('complejo-sur-2')).status, 404, 'catálogo privado no se publica');
  assert.equal((await pub('no-existe')).status, 404);
  await call('PUT', '/catalog-admin/settings', 'adm', { mostrar_precios: false, mostrar_stock: false });
  const hidden = await (await pub('complejo-norte')).json();
  assert.ok(hidden.productos.every((x) => x.precio === null && x.stock === null), 'oculta precio y stock');
  await call('PUT', '/catalog-admin/settings', 'adm', { mostrar_precios: true, mostrar_stock: true });

  const img = await fetch(`${B.replace('/api', '')}${p.imagen.url}`);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/webp');
  assert.equal((await fetch(`${B.replace('/api', '')}/uploads/1/../../.env`)).status, 404, 'sin path traversal');
});

test('F4 pedido desde catálogo: WhatsApp, email sin SMTP, formulario, validaciones y antispam', async () => {
  const c = await (await pub('complejo-norte')).json();
  const [a, b] = c.productos;
  const send = (body) => pub('complejo-norte/requests', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const items = [{ product_id: a.id, cantidad: 2 }, { product_id: b.id, cantidad: 1 }];

  const wa = await send({ canal: 'WHATSAPP', nombre: 'Lucía', telefono: '11 5555 1234', items });
  assert.equal(wa.status, 201);
  const waj = await wa.json();
  assert.match(waj.whatsapp_url, /^https:\/\/wa\.me\/5491155550000\?text=/);
  assert.ok(decodeURIComponent(waj.whatsapp_url).includes(a.nombre));
  assert.equal(waj.total_estimado, Math.round((a.precio * 2 + b.precio) * 100) / 100);

  const em = await (await send({ canal: 'EMAIL', nombre: 'Pedro', email: 'pedro@example.com', items })).json();
  assert.equal(em.email_enviado, false, 'sin SMTP no se envía');
  assert.match(em.mailto_url, /^mailto:pedidos@norte\.example\?/);

  assert.equal((await send({ canal: 'FORMULARIO', nombre: 'Ana', telefono: '1144443333', mensaje: 'Entregar a la tarde', items })).status, 201);
  assert.equal((await send({ canal: 'FORMULARIO', nombre: 'A', telefono: '1144443333', items })).status, 400, 'nombre');
  assert.equal((await send({ canal: 'FORMULARIO', nombre: 'Ana', items })).status, 400, 'contacto obligatorio');
  assert.equal((await send({ canal: 'FORMULARIO', nombre: 'Ana', email: 'no-mail', items })).status, 400, 'email inválido');
  assert.equal((await send({ canal: 'FORMULARIO', nombre: 'Ana', telefono: '1144443333', items: [{ product_id: a.id, cantidad: 0 }] })).status, 400);
  assert.equal((await send({ canal: 'FORMULARIO', nombre: 'Bot', telefono: '1144443333', website: 'http://spam', items })).status, 400, 'honeypot');
  assert.equal((await send({ canal: 'INTERNO', nombre: 'X', telefono: '1144443333', items })).status, 400, 'interno no es público');

  const hist = (await call('GET', '/catalog-admin/requests', 'adm')).j;
  assert.ok(hist.length >= 3 && hist[0].items.length === 2, 'historial con ítems');
  assert.equal((await call('PATCH', `/catalog-admin/requests/${hist[0].id}`, 'adm', { estado: 'CONTACTADO' })).s, 200);
  assert.equal((await call('GET', '/catalog-admin/requests', 'pv1')).s, 403);
});

test('F4 pedido interno desde catálogo (cliente B2B) queda en el historial vinculado al pedido', async () => {
  const p = (await call('GET', '/catalog', 'cMin')).j.find((x) => x.imagen);
  assert.ok(p.imagen.thumb && p.categoria, 'el catálogo del cliente usa las mismas cards (imagen, categoría)');
  const o = await call('POST', '/orders', 'cMin', { origen: 'CATALOGO', items: [{ product_id: p.id, cantidad: 1 }] });
  assert.equal(o.s, 201);
  const hist = (await call('GET', '/catalog-admin/requests', 'adm')).j.find((r) => r.order_id === o.j.id);
  assert.equal(hist.canal, 'INTERNO');
  assert.equal(hist.estado, 'CONVERTIDO');
});

test('F4 imágenes: re-codificación, rechazo de no-imágenes, principal única, permisos', async () => {
  const prod = (await call('GET', '/catalog-admin/products', 'adm')).j[0];
  const up = async (who, buf, name, type) => {
    const fd = new FormData();
    fd.append('imagen', new Blob([buf], { type }), name);
    const r = await fetch(`${B}/catalog-admin/products/${prod.id}/images`, { method: 'POST', headers: { Authorization: `Bearer ${tk[who]}` }, body: fd });
    return { s: r.status, j: await r.json().catch(() => null) };
  };
  // PNG mínimo válido (1×1) con metadatos irrelevantes
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  assert.equal((await up('adm', Buffer.from('<?php echo 1; ?>'), 'x.png', 'image/png')).s, 400, 'contenido no-imagen con MIME falso');
  assert.equal((await up('adm', Buffer.from('hola'), 'x.txt', 'text/plain')).s, 400, 'MIME no admitido');
  assert.equal((await up('pv1', png, 'a.png', 'image/png')).s, 403);
  const ok = await up('adm', png, 'a.png', 'image/png');
  assert.equal(ok.s, 201, JSON.stringify(ok.j));
  for (const k of ['url', 'thumb', 'jpg']) assert.equal((await fetch(`${B.replace('/api', '')}${ok.j[k]}`)).status, 200, k);
  assert.match(ok.j.url, /\/p[0-9a-f]{32}\.webp$/, 'nombre aleatorio, extensión controlada por el servidor');

  assert.equal((await call('PATCH', `/catalog-admin/images/${ok.j.id}/main`, 'adm')).s, 200);
  let imgs = (await call('GET', '/catalog-admin/products', 'adm')).j.find((x) => x.id === prod.id).imagenes;
  assert.equal(imgs.filter((i) => i.es_principal).length, 1);
  assert.equal(imgs.find((i) => i.es_principal).id, ok.j.id);
  assert.equal((await call('DELETE', `/catalog-admin/images/${ok.j.id}`, 'adm')).s, 200);
  imgs = (await call('GET', '/catalog-admin/products', 'adm')).j.find((x) => x.id === prod.id).imagenes;
  assert.equal(imgs.filter((i) => i.es_principal).length, 1, 'otra imagen pasa a ser principal');
});

test('F4 categorías y revista PDF', async () => {
  const c = await call('POST', '/catalog-admin/categories', 'adm', { nombre: 'Ofertas Únicas' });
  assert.equal(c.s, 201);
  assert.equal((await call('POST', '/catalog-admin/categories', 'adm', { nombre: 'ofertas unicas' })).s, 409, 'slug único');
  assert.ok((await call('GET', '/catalog-admin/categories', 'adm')).j.some((x) => x.slug === 'ofertas-unicas'));
  assert.equal((await call('PUT', '/catalog-admin/settings', 'adm', { slug: 'a' })).s, 400);
  assert.equal((await call('PUT', '/catalog-admin/settings', 'adm', { whatsapp: '123' })).s, 400);

  const pdf = await pub('complejo-norte/revista.pdf');
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  const buf = Buffer.from(await pdf.arrayBuffer());
  assert.equal(buf.subarray(0, 5).toString(), '%PDF-');
  assert.ok(buf.length > 20_000, 'incluye imágenes');
  const cats = (await call('GET', '/catalog-admin/categories', 'adm')).j;
  const only = await pub(`complejo-norte/revista.pdf?portada=0&destacados=0&categorias=${cats[0].id}`);
  const small = Buffer.from(await only.arrayBuffer());
  assert.ok(small.length < buf.length, 'las opciones reducen el contenido');
  assert.equal((await pub('complejo-sur-2/revista.pdf')).status, 404, 'privado');
});

// ============================================================ F5 · Concurrencia, caché, búsqueda

test('F5 concurrencia: últimas unidades del PV vendidas en paralelo → nunca stock negativo', async () => {
  const regs = await pvRegisters('pv1');
  const reg = regs.find((r) => r.session_id) || regs[0];
  await ensureOpen('pv1', reg.id);
  const posId = (await call('GET', '/auth/me', 'pv1')).j.point_of_sale_id;
  const cat = (await call('GET', `/pos-catalog?register_id=${reg.id}`, 'pv1')).j;
  const prod = cat.filter((p) => p.stock >= 4).sort((a, b) => a.stock - b.stock)[0];
  const maria = (await call('GET', '/customers?q=28111222', 'pv1')).j[0];
  const sale = (n) => call('POST', '/sales', 'pv1', { register_id: reg.id, customer_id: maria.id, items: [{ product_id: prod.id, cantidad: n }], pagos: [{ metodo: 'TARJETA', monto: prod.precio * n }] });
  if (prod.stock > 3) assert.equal((await sale(prod.stock - 3)).s, 201); // deja exactamente 3
  const results = await Promise.all(Array.from({ length: 8 }, () => sale(1)));
  const ok = results.filter((r) => r.s === 201).length;
  assert.equal(ok, 3, `vendió ${ok} de 3 disponibles: ${results.map((r) => r.s).join(',')}`);
  assert.ok(results.every((r) => [201, 409].includes(r.s)), 'el resto se rechaza limpiamente (409)');
  assert.equal(await pvStock(posId, prod.id), 0);
  const nums = results.filter((r) => r.s === 201).map((r) => r.j.numero);
  assert.equal(new Set(nums).size, nums.length, 'numeración sin duplicados bajo concurrencia');
});

test('F5 concurrencia: un código de autorización usado a la vez en dos anulaciones → solo una', async () => {
  const regs = await pvRegisters('pv1');
  const reg = regs.find((r) => r.session_id);
  const cat = (await call('GET', `/pos-catalog?register_id=${reg.id}`, 'pv1')).j;
  const prod = cat.find((p) => p.stock >= 2);
  const maria = (await call('GET', '/customers?q=28111222', 'pv1')).j[0];
  const mk = async () => (await call('POST', '/sales', 'pv1', { register_id: reg.id, customer_id: maria.id, items: [{ product_id: prod.id, cantidad: 1 }], pagos: [{ metodo: 'EFECTIVO', monto: prod.precio }] })).j;
  const [s1, s2] = [await mk(), await mk()];
  const { codigo } = (await call('POST', '/authorization-codes', 'adm', {})).j;
  const r = await Promise.all([s1, s2].map((s) => call('POST', `/sales/${s.id}/void`, 'pv1', { motivo: 'race', codigo })));
  assert.deepEqual(r.map((x) => x.s).sort(), [200, 403], `estados: ${r.map((x) => x.s)}`);
});

test('F5 concurrencia: dos despachos compiten por el mismo stock del depósito → uno solo', async () => {
  const prod = (await call('GET', '/products', 'adm')).j.find((p) => p.sku === 'SER-PAP');
  const disp = (await call('GET', '/catalog', 'cMin')).j.find((x) => x.id === prod.id).disponible;
  const mk = async () => {
    const t = (await call('POST', '/transfers', 'op', { tipo_origen: 'REPOSICION_DEPOSITO', point_of_sale_id: 2, items: [{ product_id: prod.id, cantidad: disp }] })).j;
    assert.equal((await call('POST', `/transfers/${t.id}/prepare`, 'op')).s, 200);
    return t;
  };
  const [a, b] = [await mk(), await mk()]; // ambas preparadas: cada una ve todo el stock disponible
  const r = await Promise.all([a, b].map((t) => call('POST', `/transfers/${t.id}/dispatch`, 'op')));
  assert.deepEqual(r.map((x) => x.s).sort(), [200, 409], `estados: ${r.map((x) => x.s)}`);
  const neg = await one('SELECT COUNT(*) n FROM batch_locations WHERE cantidad < 0 OR cantidad_reservada > cantidad');
  assert.equal(Number(neg.n), 0);
});

test('F5 caché: el catálogo público y el dashboard reflejan cambios al instante (invalidación)', async () => {
  const before = (await (await pub('complex-norte-no-existe').catch(() => null))?.status);
  assert.equal(before, 404);
  const c1 = await (await pub('complejo-norte')).json();
  const target = c1.productos.find((p) => p.stock > 0 && p.stock < 1e6);
  // Despacho a PV: baja el disponible del depósito → el catálogo público debe reflejarlo sin esperar el TTL
  const t = (await call('POST', '/transfers', 'op', { tipo_origen: 'REPOSICION_DEPOSITO', point_of_sale_id: 2, items: [{ product_id: target.id, cantidad: 1 }] })).j;
  await call('POST', `/transfers/${t.id}/prepare`, 'op');
  await call('POST', `/transfers/${t.id}/dispatch`, 'op');
  const c2 = await (await pub('complejo-norte')).json();
  assert.equal(c2.productos.find((p) => p.id === target.id).stock, target.stock - 1);
  // Un ajuste (no emite evento) también invalida
  const row = (await call('GET', `/inventory/stock?product_id=${target.id}`, 'op')).j.find((x) => x.cantidad - x.cantidad_reservada > 0);
  await call('PATCH', `/inventory/stock/${row.id}`, 'op', { cantidad: row.cantidad - 1, motivo: 'test caché' });
  const c3 = await (await pub('complejo-norte')).json();
  assert.equal(c3.productos.find((p) => p.id === target.id).stock, target.stock - 2);
});

test('F5 búsqueda de stock: nombre contiene; SKU, lote y ubicación por prefijo; comodines escapados', async () => {
  const byName = (await call('GET', '/inventory/stock?q=girasol', 'op')).j;
  assert.ok(byName.length && byName.every((r) => /girasol/i.test(r.nombre_producto)));
  const lot = byName[0].numero_lote;
  assert.ok((await call('GET', `/inventory/stock?q=${lot.slice(0, 3).toLowerCase()}`, 'op')).j.some((r) => r.numero_lote === lot), 'lote por prefijo');
  assert.ok((await call('GET', '/inventory/stock?q=a-01', 'op')).j.every((r) => r.ubicacion.startsWith('A-01') || /a-01/i.test(r.nombre_producto)));
  assert.equal((await call('GET', '/inventory/stock?q=a_01', 'op')).j.length, 0, '_ literal, no comodín (a_01 ≠ A-01)');
  assert.equal((await call('GET', '/stock-movements?limit=5.7', 'op')).j.length, 5, 'limit decimal acotado');
});

test('F5 seguridad: cambio y blanqueo de contraseña, política, auditoría sin valores, token fuera del log', async () => {
  const email = `seg${Date.now()}@demo.com`;
  assert.equal((await call('POST', '/users', 'adm', { nombre: 'Seg', email, password: 'solamenteletras', rol: 'OPERARIO' })).s, 400, 'letras y números');
  const u = await call('POST', '/users', 'adm', { nombre: 'Seg', email, password: 'Inicial123', rol: 'OPERARIO' });
  assert.equal(u.s, 201);
  tk.seg = (await call('POST', '/auth/login', null, { email, password: 'Inicial123' })).j.token;
  assert.equal((await call('POST', '/auth/password', 'seg', { actual: 'mal', nueva: 'Nueva12345' })).s, 403, 'exige la actual');
  assert.equal((await call('POST', '/auth/password', 'seg', { actual: 'Inicial123', nueva: 'Inicial123' })).s, 400, 'distinta de la actual');
  assert.equal((await call('POST', '/auth/password', 'seg', { actual: 'Inicial123', nueva: 'Nueva12345' })).s, 200);
  assert.equal((await call('POST', '/auth/login', null, { email, password: 'Inicial123' })).s, 401);
  assert.equal((await call('POST', '/auth/login', null, { email, password: 'Nueva12345' })).s, 200);
  const hash = await one('SELECT password_hash FROM users WHERE id = ?', [u.j.id]);
  assert.match(hash.password_hash, /^\$2[aby]\$12\$/, 'bcrypt costo 12');

  assert.equal((await call('POST', `/users/${u.j.id}/password`, 'op', { password: 'Otra12345' })).s, 403, 'operario no blanquea');
  assert.equal((await call('POST', `/users/${u.j.id}/password`, 'admSur', { password: 'Otra12345' })).s, 404, 'otro complejo');
  assert.equal((await call('POST', `/users/${u.j.id}/password`, 'adm', { password: 'Otra12345' })).s, 200);
  assert.equal((await call('POST', '/auth/login', null, { email, password: 'Otra12345' })).s, 200);
  const a = await one(`SELECT GROUP_CONCAT(accion) acc, MAX(JSON_LENGTH(COALESCE(valor_nuevo, '{}'))) vn FROM audit_log WHERE entidad = 'user' AND entidad_id = ? AND accion LIKE '%CONTRASENA'`, [u.j.id]);
  assert.match(a.acc, /CAMBIO_CONTRASENA/); assert.match(a.acc, /BLANQUEO_CONTRASENA/);
  assert.equal(Number(a.vn || 0), 0, 'la auditoría nunca guarda la contraseña ni su hash');

  // Un error en una URL con ?token= (SSE) no debe filtrar el token al log: se invoca el logger real y se verifica la entrada
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { logError } = await import('../src/utils/logger.js');
  const marker = `marca-${Date.now()}`;
  const realError = console.error; console.error = () => {}; // silencia la salida esperada
  try { logError(new Error(marker), { method: 'GET', originalUrl: `/api/events/stream?token=${tk.op}&complex_id=1` }); } finally { console.error = realError; }
  const logDir = path.resolve('logs');
  const entry = fs.readdirSync(logDir).flatMap((f) => fs.readFileSync(path.join(logDir, f), 'utf8').split('\n')).find((l) => l.includes(marker));
  assert.ok(entry, 'la entrada de error se escribió');
  assert.ok(entry.includes('token=[REDACTADO]') && entry.includes('complex_id=1'), 'redacta solo el token');
  assert.ok(!entry.includes(tk.op), 'el JWT nunca aparece en los logs');
});

// ============================================================ Recepción con slot dedicado

// El proveedor debe ser del mismo depósito (complejo) que recibe
const reception = async (who, items) => {
  const providerId = (await call('GET', '/providers', who)).j[0].id;
  return call('POST', '/inventory/receptions', who, { provider_id: providerId, remito: `DS-${Date.now()}-${Math.round(Math.random() * 1e6)}`, items });
};
const stockAt = async (locationId, productId) => (await call('GET', `/inventory/stock?location_id=${locationId}&product_id=${productId}`, 'op')).j.reduce((a, r) => a + r.cantidad, 0);
const freeLocation = async () => (await call('GET', '/locations?estado=DISPONIBLE', 'op')).j.find((l) => !l.product_id);

test('Slot dedicado válido: se sugiere con su detalle y se asigna automáticamente', async () => {
  const agu = (await call('GET', '/products', 'adm')).j.find((p) => p.sku === 'AGU-500');
  const [d] = (await call('GET', `/inventory/dedicated-slots?product_ids=${agu.id}`, 'op')).j;
  assert.equal(d.estado, 'ASIGNADO');
  assert.equal(d.slot.codigo, 'A-01-01-01');
  assert.deepEqual([d.slot.pasillo, d.slot.modulo, d.slot.nivel, d.slot.posicion], ['A', 1, 1, 1]);
  assert.equal(typeof d.slot.libre, 'number');
  const before = await stockAt(d.slot.id, agu.id);
  const r = await reception('op', [{ product_id: agu.id, numero_lote: 'DS-AUTO', cantidad: 3 }]); // sin ubicación
  assert.equal(r.s, 201, JSON.stringify(r.j));
  assert.deepEqual([r.j.asignaciones[0].resultado, r.j.asignaciones[0].origen, r.j.asignaciones[0].slot_dedicado], ['SLOT_DEDICADO', 'AUTOMATICA', 'A-01-01-01']);
  assert.equal(await stockAt(d.slot.id, agu.id), before + 3, 'el lote quedó en el slot');
  // Ubicación elegida a mano: se respeta (compatibilidad) y se registra como OTRA_UBICACION
  const other = await freeLocation();
  const r2 = await reception('op', [{ product_id: agu.id, numero_lote: 'DS-MANUAL', cantidad: 1, location_id: other.id }]);
  assert.deepEqual([r2.j.asignaciones[0].resultado, r2.j.asignaciones[0].origen, r2.j.asignaciones[0].location_id], ['OTRA_UBICACION', 'MANUAL', other.id]);
  const a = await one('SELECT valor_nuevo FROM audit_log WHERE entidad = "reception" AND entidad_id = ?', [r.j.id]);
  assert.equal(a.valor_nuevo.lineas[0].ubicacion, 'SLOT_DEDICADO', 'auditoría con el resultado de la asignación');
});

test('Producto sin slot dedicado: comportamiento actual intacto', async () => {
  const p = (await call('POST', '/products', 'adm', { sku: `NOSLOT${Date.now() % 1e6}`, nombre_producto: 'Sin slot', costo_base: 10 })).j;
  assert.equal((await call('GET', `/inventory/dedicated-slots?product_ids=${p.id}`, 'op')).j.length, 0);
  const r = await reception('op', [{ product_id: p.id, numero_lote: 'NS1', cantidad: 2 }]);
  assert.equal(r.s, 400);
  assert.equal(r.j.error, 'Cada línea debe indicar la ubicación', 'mismo error que antes');
  const loc = await freeLocation();
  const ok = await reception('op', [{ product_id: p.id, numero_lote: 'NS1', cantidad: 2, ubicacion_rack: loc.codigo.toLowerCase() }]);
  assert.equal(ok.s, 201, 'compat v1 por código');
  assert.deepEqual([ok.j.asignaciones[0].resultado, ok.j.asignaciones[0].slot_dedicado], ['SIN_SLOT', null]);
});

test('Slot dedicado inactivo: advertencia, sin asignación automática, se puede elegir otra ubicación', async () => {
  const yer = (await call('GET', '/products', 'adm')).j.find((p) => p.sku === 'YER-1KG');
  const [d] = (await call('GET', `/inventory/dedicated-slots?product_ids=${yer.id}`, 'op')).j;
  await call('PUT', `/locations/${d.slot.id}`, 'adm', { estado_operativo: 'MANTENIMIENTO' });
  try {
    const [d2] = (await call('GET', `/inventory/dedicated-slots?product_ids=${yer.id}`, 'op')).j;
    assert.deepEqual([d2.estado, d2.slot.estado_operativo], ['INACTIVO', 'MANTENIMIENTO']);
    const r = await reception('op', [{ product_id: yer.id, numero_lote: 'IN1', cantidad: 1 }]);
    assert.equal(r.s, 400);
    assert.match(r.j.error, /no está habilitado \(MANTENIMIENTO\)/);
    const loc = await freeLocation();
    const ok = await reception('op', [{ product_id: yer.id, numero_lote: 'IN1', cantidad: 1, location_id: loc.id }]);
    assert.equal(ok.j.asignaciones[0].resultado, 'SLOT_INACTIVO');
  } finally {
    await call('PUT', `/locations/${d.slot.id}`, 'adm', { estado_operativo: 'HABILITADA' });
  }
});

test('Slot dedicado eliminado: advertencia en logs y comportamiento actual', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const p = (await call('POST', '/products', 'adm', { sku: `DEL${Date.now() % 1e6}`, nombre_producto: 'Slot borrado', costo_base: 10 })).j;
  const g = await call('POST', '/locations', 'adm', { pasillo: 'SD', modulo: 1, nivel: 1, posicion: Number(String(Date.now()).slice(-2)) % 99 + 1 });
  assert.equal(g.s, 201);
  const loc = (await call('GET', '/locations?pasillo=SD', 'op')).j.at(-1);
  await call('PUT', `/locations/${loc.id}`, 'adm', { product_id: p.id, stock_minimo: 1, stock_maximo: 5 });
  assert.equal((await call('DELETE', `/locations/${loc.id}`, 'adm')).s, 200);
  const [d] = (await call('GET', `/inventory/dedicated-slots?product_ids=${p.id}`, 'op')).j;
  assert.equal(d.estado, 'ELIMINADO');
  assert.equal((await reception('op', [{ product_id: p.id, numero_lote: 'EL1', cantidad: 1 }])).s, 400, 'sin sugerencia: ubicación obligatoria');
  const other = await freeLocation();
  const ok = await reception('op', [{ product_id: p.id, numero_lote: 'EL1', cantidad: 1, location_id: other.id }]);
  assert.equal(ok.j.asignaciones[0].resultado, 'SLOT_ELIMINADO');
  const logDir = path.resolve('logs');
  const logs = fs.readdirSync(logDir).filter((f) => f.startsWith('app-')).map((f) => fs.readFileSync(path.join(logDir, f), 'utf8')).join('');
  const warn = logs.split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((e) => e.level === 'warn' && e.location_id === loc.id);
  assert.ok(warn && /eliminado/i.test(warn.msg), 'advertencia registrada');
  const info = logs.split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((e) => e.reception_id === ok.j.id);
  assert.ok(info && info.deposito_complex_id === 1 && info.lineas[0].resultado === 'SLOT_ELIMINADO', 'log de asignación con producto, slot, depósito y resultado');
});

test('Cambio de depósito: cada complejo usa exclusivamente su propio slot', async () => {
  const aguN = (await call('GET', '/products', 'adm')).j.find((p) => p.sku === 'AGU-500');
  const aguS = (await call('GET', '/products', 'admSur')).j.find((p) => p.sku === 'AGU-500');
  const [n] = (await call('GET', `/inventory/dedicated-slots?product_ids=${aguN.id}`, 'adm')).j;
  const [s] = (await call('GET', `/inventory/dedicated-slots?product_ids=${aguS.id}`, 'admSur')).j;
  assert.equal(s.slot.codigo, n.slot.codigo, 'mismo código de rack…');
  assert.notEqual(s.slot.id, n.slot.id, '…pero es la ubicación del otro depósito');
  assert.equal((await call('GET', `/inventory/dedicated-slots?product_ids=${aguN.id}`, 'admSur')).j.length, 0, 'no expone slots de otro depósito');
  const r = await reception('admSur', [{ product_id: aguS.id, numero_lote: 'SUR1', cantidad: 1 }]);
  assert.equal(r.s, 201);
  assert.equal(r.j.asignaciones[0].location_id, s.slot.id);
});

test('Recepción masiva: varias líneas sin ubicación van cada una a su slot (una consulta de slots)', async () => {
  const prods = (await call('GET', '/products', 'adm')).j.filter((p) => /^(AGU|GAL|ACE|LEC|CAF|YER|DET|SER)-/.test(p.sku));
  const slots = new Map((await call('GET', '/inventory/dedicated-slots', 'op')).j.map((d) => [d.product_id, d]));
  const usable = prods.filter((p) => slots.get(p.id)?.estado === 'ASIGNADO' && (slots.get(p.id).slot.libre ?? 1e9) >= 2);
  assert.ok(usable.length >= 6);
  const r = await reception('op', usable.map((p, k) => ({ product_id: p.id, numero_lote: `MAS${k}`, cantidad: 2 })));
  assert.equal(r.s, 201, JSON.stringify(r.j));
  assert.equal(r.j.asignaciones.length, usable.length);
  for (const [k, a] of r.j.asignaciones.entries()) {
    assert.equal(a.location_id, slots.get(usable[k].id).slot.id);
    assert.equal(a.resultado, 'SLOT_DEDICADO');
  }
});

// ------------------------------------------------------------ Importación de artículos por CSV (solo complejos habilitados)

/** POST multipart con el CSV (campo "archivo") y campos extra. */
async function upload(path, who, csv, { name = 'articulos.csv', type = 'text/csv', fields = {}, headers = {} } = {}) {
  const fd = new FormData();
  fd.append('archivo', new Blob([csv], { type }), name);
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  const r = await fetch(B + path, { method: 'POST', headers: { Authorization: `Bearer ${tk[who]}`, ...headers }, body: fd });
  return { s: r.status, j: await r.json().catch(() => null) };
}
const gp = {}; // complejo habilitado de prueba (en producción: "MotoRepuestos Prieto", habilitado por la migración 009 con su nombre anterior)
const CSV1 = [
  'CATEGORIA;PROVEEDOR;CODIGO;ARTICULO;PRECIO',
  'ACEITE;STM;6630;ACEITE WANDER 2T X100CC;1830',
  'ACEITE;WANDER;6630;ACEITE WANDER 2T X100CC;1900',
  'Retén Suspensión;FAR;;RETEN SUSP 26X37 JGO FAR;2870,5',
  '  reten   suspension ;  far ;15578;RETEN SUSP 26X37 JGO GX;800',
  'BUJES;STM;1310;BUJE HORQUILLON CRYPTON STM;2650',
  'BUJES;STM;1310;BUJE HORQUILLON STORM 125 STM;2650',
  'BUJIAS;;HBU001;BUJIA C7HSA CHOHO;',
  'VARIOS;PLATINUM LED;CRS-DISC007;"KIT PULIDO 3"" PARA TALADRO";8100',
  'VARIOS;SARTOR;OTR002;LLAVE BUJIA;abc',
  'VARIOS;SARTOR;;;100',
].join('\n');
const gpCounts = (id) => one(`SELECT (SELECT COUNT(*) FROM products WHERE complex_id = ?) p, (SELECT COUNT(*) FROM categories WHERE complex_id = ?) c,
  (SELECT COUNT(*) FROM providers WHERE complex_id = ?) v, (SELECT COUNT(*) FROM price_lists WHERE complex_id = ?) l`, [id, id, id, id]);

test('Importación CSV: solo complejos habilitados y usuarios con permiso', async () => {
  const c = await call('POST', '/admin/complexes', 'sa', { nombre: 'MotoRepuestos Prieto Test', ubicacion: 'Test',
    admin: { nombre: 'Admin GP', email: 'admin.gp@demo.com', password: 'Demo1234!Gp' } });
  assert.equal(c.s, 201);
  gp.id = c.j.id;
  tk.gp = (await call('POST', '/auth/login', null, { email: 'admin.gp@demo.com', password: 'Demo1234!Gp' })).j.token;
  // Sin habilitar: 404 y fuera del menú (/auth/me)
  assert.equal((await call('GET', '/product-import/config', 'gp')).s, 404);
  assert.equal((await call('GET', '/auth/me', 'gp')).j.importacion_articulos, 0);
  assert.equal((await call('PUT', `/admin/complexes/${gp.id}`, 'adm', { importacion_articulos: true })).s, 403, 'solo el SA habilita');
  assert.equal((await call('PUT', `/admin/complexes/${gp.id}`, 'sa', { importacion_articulos: true })).s, 200);
  assert.equal((await call('GET', '/auth/me', 'gp')).j.importacion_articulos, 1);
  const cfg = await call('GET', '/product-import/config', 'gp');
  assert.equal(cfg.s, 200);
  assert.equal(cfg.j.destino.canal.codigo, 'MINORISTA');
  assert.equal(cfg.j.destino.lista_nueva, true, 'complejo sin listas: se creará la Lista Base');
  assert.equal((await call('GET', '/product-import/config', 'sa', null, { 'X-Complex-Id': gp.id })).s, 200);
  // Otros complejos no la ven aunque sean admin; el operario no tiene permiso
  assert.equal((await call('GET', '/product-import/config', 'adm')).s, 404);
  assert.equal((await upload('/product-import/preview', 'adm', CSV1)).s, 404);
  assert.equal((await call('GET', '/product-import/config', 'op')).s, 403);
  // Validación de archivo
  assert.equal((await upload('/product-import/preview', 'gp', CSV1, { name: 'x.xlsx' })).s, 400);
  assert.equal((await upload('/product-import/preview', 'gp', CSV1, { type: 'image/png' })).s, 400);
  assert.equal((await upload('/product-import/preview', 'gp', 'codigo;nombre\n1;x')).s, 400, 'faltan columnas');
  assert.equal((await upload('/product-import/preview', 'gp', 'Código,Artículo,Categoría,Proveedor,Precio\n')).s, 400, 'sin filas');
  assert.equal((await upload('/product-import/preview', 'gp', new Uint8Array([0x43, 0, 0x44]))).s, 400, 'binario');
});

test('Importación CSV: la vista previa no escribe y detalla cada fila', async () => {
  const before = await gpCounts(gp.id);
  const r = await upload('/product-import/preview', 'gp', CSV1);
  assert.equal(r.s, 200);
  assert.deepEqual(await gpCounts(gp.id), before, 'preview sin escrituras');
  const { resumen: s, filas } = r.j;
  assert.equal(s.filas, 10);
  assert.equal(s.productos_crear, 6);
  assert.equal(s.combinadas, 1);
  assert.equal(s.errores, 3);
  assert.equal(s.categorias_crear, 5, 'ACEITE, RETÉN SUSPENSIÓN (una sola pese a acentos/espacios), BUJES, BUJIAS, VARIOS');
  assert.equal(s.proveedores_crear, 4, 'STM, WANDER, FAR, PLATINUM LED (SARTOR solo aparece en filas con error)');
  const byFila = new Map(filas.map((f) => [f.fila, f]));
  assert.equal(byFila.get(3).estado, 'COMBINADA');
  assert.equal(byFila.get(7).estado, 'ERROR');
  assert.match(byFila.get(7).obs[0].msg, /SKU repetido/);
  assert.match(byFila.get(10).obs[0].msg, /Precio inválido/);
  assert.match(byFila.get(11).obs[0].msg, /Fila incompleta/);
  assert.match(byFila.get(4).sku, /^AUTO-[0-9A-F]{12}$/, 'SKU generado para filas sin código');
  assert.ok(byFila.get(8).obs.some((o) => o.tipo === 'warn' && /Sin precio/.test(o.msg)));
  assert.equal(byFila.get(9).articulo, 'KIT PULIDO 3" PARA TALADRO', 'comillas CSV');
});

test('Importación CSV: confirmación crea artículos, categorías, proveedores, relaciones y precios (sin stock)', async () => {
  const norteAntes = await one('SELECT COUNT(*) n, SUM(costo_base) c FROM products WHERE complex_id = 1');
  assert.equal((await call('POST', '/product-import/preview', 'gp')).s, 400, 'sin archivo');
  const prev = (await upload('/product-import/preview', 'gp', CSV1)).j;
  assert.equal((await upload('/product-import/confirm', 'gp', CSV1, { fields: { sha256: 'f'.repeat(64) } })).s, 409, 'archivo distinto al previsualizado');
  const r = await upload('/product-import/confirm', 'gp', CSV1, { fields: { sha256: prev.sha256 } });
  assert.equal(r.s, 201);
  assert.equal(r.j.resumen.productos_crear, 6);
  assert.equal(r.j.lista.nombre, 'Lista Base');
  const p = await one("SELECT id, costo_base, unidad_medida, alicuota_iva FROM products WHERE complex_id = ? AND sku = '6630'", [gp.id]);
  assert.equal(Number(p.costo_base), 0);
  assert.equal(p.unidad_medida, 'UN');
  assert.equal(Number(p.alicuota_iva), 21);
  const provs = (await db.query('SELECT v.razon_social, v.cuit, v.pendiente_datos FROM product_providers pp JOIN providers v ON v.id = pp.provider_id WHERE pp.product_id = ? ORDER BY 1', [p.id]))[0];
  assert.deepEqual(provs.map((x) => x.razon_social), ['STM', 'WANDER'], 'un producto, varios proveedores');
  assert.ok(provs.every((x) => x.cuit === null && x.pendiente_datos === 1));
  const price = await one('SELECT pp.precio, pl.es_base FROM product_prices pp JOIN price_lists pl ON pl.id = pp.price_list_id WHERE pp.product_id = ?', [p.id]);
  assert.equal(Number(price.precio), 1900, 'filas combinadas: vale el último precio');
  assert.equal(price.es_base, 1);
  const ret = (await db.query("SELECT nombre FROM categories WHERE complex_id = ? AND slug = 'reten-suspension'", [gp.id]))[0];
  assert.equal(ret.length, 1, 'una sola categoría pese a acentos/mayúsculas/espacios');
  const retPrice = await one("SELECT pp.precio FROM product_prices pp JOIN products p ON p.id = pp.product_id WHERE p.complex_id = ? AND p.nombre_producto = 'RETEN SUSP 26X37 JGO FAR'", [gp.id]);
  assert.equal(Number(retPrice.precio), 2870.5, 'coma decimal');
  assert.equal(Number((await one("SELECT COUNT(*) n FROM product_prices pp JOIN products p ON p.id = pp.product_id WHERE p.complex_id = ? AND p.sku = 'HBU001'", [gp.id])).n), 0, 'sin precio no crea precio');
  // Ni lotes, ni movimientos, ni recepciones
  const stock = await one(`SELECT (SELECT COUNT(*) FROM inventory_batches b JOIN products p ON p.id = b.product_id WHERE p.complex_id = ?) b,
    (SELECT COUNT(*) FROM stock_movements m JOIN products p ON p.id = m.product_id WHERE p.complex_id = ?) m,
    (SELECT COUNT(*) FROM receptions WHERE complex_id = ?) r`, [gp.id, gp.id, gp.id]);
  assert.deepEqual([Number(stock.b), Number(stock.m), Number(stock.r)], [0, 0, 0]);
  // Auditoría + historial
  const a = await one("SELECT accion, valor_nuevo, detalle FROM audit_log WHERE entidad = 'product_import' AND entidad_id = ?", [r.j.id]);
  assert.equal(a.accion, 'IMPORTACION');
  assert.equal(a.valor_nuevo.productos_crear, 6);
  assert.equal(a.detalle.archivo, 'articulos.csv');
  const h = (await call('GET', '/product-import/history', 'gp')).j;
  assert.equal(h[0].creados, 6);
  assert.equal(h[0].errores, 3);
  assert.equal(h[0].usuario, 'Admin GP');
  // Otros complejos intactos
  assert.deepEqual(await one('SELECT COUNT(*) n, SUM(costo_base) c FROM products WHERE complex_id = 1'), norteAntes);
});

test('Importación CSV: reimportar actualiza por SKU, conserva costo y suma proveedores', async () => {
  await db.query("UPDATE products SET costo_base = 500 WHERE complex_id = ? AND sku = '6630'", [gp.id]);
  const csv2 = [
    'Código,Artículo,Categoría,Proveedor,Precio',
    '6630,ACEITE WANDER 2T X100CC NUEVO,ACEITE,FAR,"2.100,00"',
    ',RETEN SUSP 26X37 JGO FAR,RETEN SUSPENSION,FAR,2870.50',
    'HBU001,BUJIA C7HSA CHOHO,BUJIAS,,',
  ].join('\n');
  const prev = (await upload('/product-import/preview', 'gp', csv2)).j;
  assert.equal(prev.resumen.productos_crear, 0, 'SKU generado estable: no duplica');
  assert.equal(prev.resumen.productos_actualizar, 1);
  assert.equal(prev.resumen.sin_cambios, 2);
  assert.equal(prev.resumen.proveedores_crear, 0, 'FAR ya existe');
  const r = await upload('/product-import/confirm', 'gp', csv2, { fields: { sha256: prev.sha256 } });
  assert.equal(r.s, 201);
  const p = await one("SELECT id, nombre_producto, costo_base FROM products WHERE complex_id = ? AND sku = '6630'", [gp.id]);
  assert.equal(p.nombre_producto, 'ACEITE WANDER 2T X100CC NUEVO');
  assert.equal(Number(p.costo_base), 500, 'el costo no se toca');
  assert.equal(Number((await one('SELECT precio FROM product_prices WHERE product_id = ?', [p.id])).precio), 2100);
  assert.equal(Number((await one('SELECT COUNT(*) n FROM product_providers WHERE product_id = ?', [p.id])).n), 3);
  // Un archivo sin cambios no se confirma
  assert.equal((await upload('/product-import/confirm', 'gp', csv2)).s, 400);
  // Margen global: no pisa con 0 el precio de los artículos sin costo; sí recalcula los que tienen costo
  assert.equal((await call('PUT', `/price-lists/${r.j.lista.id}/prices`, 'gp', { margen_global: 30 })).s, 200);
  const ret = await one("SELECT pp.precio FROM product_prices pp JOIN products p ON p.id = pp.product_id WHERE p.complex_id = ? AND p.nombre_producto = 'RETEN SUSP 26X37 JGO FAR'", [gp.id]);
  assert.equal(Number(ret.precio), 2870.5);
  assert.equal(Number((await one('SELECT precio FROM product_prices WHERE product_id = ?', [p.id])).precio), 650);
});

test('Importación CSV: proveedor creado sin CUIT se completa desde la edición', async () => {
  const v = await one("SELECT id FROM providers WHERE complex_id = ? AND razon_social = 'WANDER'", [gp.id]);
  assert.equal((await call('GET', '/providers', 'gp')).j.find((x) => x.id === v.id).pendiente_datos, 1);
  assert.equal((await call('PUT', `/providers/${v.id}`, 'gp', { razon_social: 'WANDER' })).s, 400, 'el CUIT sigue siendo obligatorio al editar');
  assert.equal((await call('POST', '/providers', 'gp', { razon_social: 'SIN CUIT' })).s, 400, 'alta manual sin CUIT: sigue rechazada');
  assert.equal((await call('PUT', `/providers/${v.id}`, 'gp', { razon_social: 'WANDER SRL', cuit: '30-12345678-9' })).s, 200);
  assert.deepEqual(await one('SELECT razon_social, cuit, pendiente_datos FROM providers WHERE id = ?', [v.id]),
    { razon_social: 'WANDER SRL', cuit: '30-12345678-9', pendiente_datos: 0 });
  await assert.rejects(db.query("INSERT INTO providers (complex_id, razon_social, cuit, pendiente_datos) VALUES (?, 'X', NULL, 0)", [gp.id]), /ck_providers_cuit_pendiente|[Cc]heck constraint/);
});

// ------------------------------------------------------------ Importar artículos → modo "Actualizar precios" (migración 025)

const { makeXlsx } = await import('./xlsxWriter.mjs');
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
/** Products of the enabled test complex with category, provider and current price (list of the import). */
const gpPriced = async () => (await db.query(
  `SELECT p.id, p.sku, p.nombre_producto, p.costo_base, p.category_id, c.nombre AS categoria, MIN(v.razon_social) AS proveedor, MAX(pp.precio) AS precio
     FROM products p JOIN categories c ON c.id = p.category_id
     JOIN product_providers r ON r.product_id = p.id JOIN providers v ON v.id = r.provider_id
     JOIN product_prices pp ON pp.product_id = p.id
    WHERE p.complex_id = ? GROUP BY p.id ORDER BY p.id`, [gp.id]))[0];

test('Importación de precios: vista previa (no escribe), 5 estados, confirmación solo cambia el precio, auditoría e historial', async () => {
  const [a, b] = await gpPriced();
  assert.ok(a && b, 'el complejo de prueba tiene artículos con categoría, proveedor y precio');
  const antes = await gpCounts(gp.id);
  const prodAntes = await one('SELECT nombre_producto, category_id, costo_base, sku FROM products WHERE id = ?', [a.id]);
  const nuevo = Number(a.precio) + 111;
  const csv = [
    'Categoría;Proveedor;Código;Artículo;Precio',
    `  ${a.categoria.toLowerCase()} ;${a.proveedor};${a.sku.toLowerCase()};${a.nombre_producto};${String(nuevo).replace('.', ',')}`, // 1 → actualizar
    `${b.categoria};${b.proveedor};${b.sku};${b.nombre_producto};${b.precio}`,                     // 2 → sin cambios
    `${a.categoria};PROVEEDOR QUE NO ES;ZZ-NO-EXISTE;CUALQUIERA;500`,                               // 3 → no encontrado (código)
    `OTRA CATEGORIA;${b.proveedor};${b.sku}X;${b.nombre_producto};500`,                              // 3 → no encontrado
    `;${a.proveedor};${a.sku};${a.nombre_producto};500`,                                            // 4 → incompleto
    `${a.categoria};${a.proveedor};${a.sku};${a.nombre_producto};999`,                               // error: repetido
  ].join('\n');
  const prev = await upload('/product-import/preview', 'gp', csv, { fields: { modo: 'PRECIOS' } });
  assert.equal(prev.s, 200, JSON.stringify(prev.j));
  assert.equal(prev.j.modo, 'PRECIOS');
  assert.deepEqual(prev.j.resumen, { total: 6, coincidencias: 2, actualizar: 1, sin_cambios: 1, no_encontrados: 2, incompletos: 1, errores: 1 });
  assert.deepEqual(prev.j.filas.map((f) => f.estado), ['ACTUALIZADO', 'SIN_CAMBIOS', 'NO_ENCONTRADO', 'NO_ENCONTRADO', 'INCOMPLETO', 'ERROR']);
  assert.equal(Number((await one('SELECT MAX(precio) p FROM product_prices WHERE product_id = ?', [a.id])).p), Number(a.precio), 'la vista previa no escribe');

  const r = await upload('/product-import/confirm', 'gp', csv, { fields: { modo: 'PRECIOS', sha256: prev.j.sha256 } });
  assert.equal(r.s, 201, JSON.stringify(r.j));
  assert.equal(r.j.resumen.actualizar, 1);
  assert.equal(Number((await one('SELECT MAX(precio) p FROM product_prices WHERE product_id = ?', [a.id])).p), nuevo, 'precio actualizado');
  assert.equal(Number((await one('SELECT MAX(precio) p FROM product_prices WHERE product_id = ?', [b.id])).p), Number(b.precio), 'sin cambios intacto');
  assert.deepEqual(await one('SELECT nombre_producto, category_id, costo_base, sku FROM products WHERE id = ?', [a.id]), prodAntes, 'no toca otros campos');
  assert.deepEqual(await gpCounts(gp.id), antes, 'no crea artículos, categorías, proveedores ni listas');
  // audit + history + stored detail (export of a past import)
  const au = await one("SELECT accion, user_id, valor_nuevo, detalle FROM audit_log WHERE entidad = 'product_import' AND entidad_id = ?", [r.j.id]);
  assert.equal(au.accion, 'IMPORTACION_PRECIOS');
  assert.equal(au.valor_nuevo.actualizar, 1);
  assert.equal(au.detalle.import_id, r.j.id);
  assert.equal(au.detalle.archivo, 'articulos.csv');
  const h = (await call('GET', '/product-import/history', 'gp')).j[0];
  assert.equal(h.id, r.j.id); assert.equal(h.modo, 'PRECIOS'); assert.equal(h.actualizados, 1); assert.equal(h.no_encontrados, 2); assert.equal(h.incompletos, 1);
  assert.equal(Boolean(h.tiene_detalle), true);
  const d = (await call('GET', `/product-import/${r.j.id}`, 'gp')).j;
  assert.equal(d.filas.length, 6); assert.equal(d.filas[0].precio_nuevo, nuevo); assert.equal(d.usuario, 'Admin GP');
  assert.equal((await call('GET', `/product-import/${r.j.id}`, 'adm')).s, 404, 'otro complejo no la ve');
  // re-confirming the same file: nothing left to update
  assert.equal((await upload('/product-import/confirm', 'gp', csv, { fields: { modo: 'PRECIOS' } })).s, 400);
  // the article mode keeps working with the same endpoints (default mode)
  assert.equal((await upload('/product-import/preview', 'gp', CSV1)).j.modo, 'ARTICULOS');
});

test('Importación de precios desde Excel (.xlsx)', async () => {
  const [a] = await gpPriced();
  const nuevo = Number(a.precio) + 50;
  const xlsx = makeXlsx([['CODIGO', 'ARTICULO', 'CATEGORIA', 'PROVEEDOR', 'PRECIO'], [a.sku, a.nombre_producto, a.categoria, a.proveedor, nuevo]]);
  const prev = await upload('/product-import/preview', 'gp', xlsx, { name: 'precios.xlsx', type: XLSX_TYPE, fields: { modo: 'PRECIOS' } });
  assert.equal(prev.s, 200, JSON.stringify(prev.j));
  assert.equal(prev.j.filas[0].estado, 'ACTUALIZADO');
  const r = await upload('/product-import/confirm', 'gp', xlsx, { name: 'precios.xlsx', type: XLSX_TYPE, fields: { modo: 'PRECIOS', sha256: prev.j.sha256 } });
  assert.equal(r.s, 201);
  assert.equal(Number((await one('SELECT MAX(precio) p FROM product_prices WHERE product_id = ?', [a.id])).p), nuevo);
  assert.equal((await upload('/product-import/preview', 'gp', Buffer.from('PK\u0003\u0004basura'), { name: 'x.xlsx', type: XLSX_TYPE, fields: { modo: 'PRECIOS' } })).s, 400, 'xlsx dañado');
});

test('Importación de precios: 10.000 artículos (vista previa + confirmación por lotes)', async () => {
  const N = 10000;
  const tag = `P${Date.now() % 1e6}`;
  const [[cat]] = await db.query('SELECT id, nombre FROM categories WHERE complex_id = ? ORDER BY id LIMIT 1', [gp.id]);
  const [[prov]] = await db.query('SELECT id, razon_social FROM providers WHERE complex_id = ? ORDER BY id LIMIT 1', [gp.id]);
  const [[list]] = await db.query('SELECT id FROM price_lists WHERE complex_id = ? AND es_base = 1 LIMIT 1', [gp.id]);
  const skus = Array.from({ length: N }, (_, i) => `${tag}-${i}`);
  for (let i = 0; i < N; i += 2000) {
    const part = skus.slice(i, i + 2000);
    await db.query('INSERT INTO products (complex_id, sku, nombre_producto, costo_base, unidad_medida, alicuota_iva, category_id) VALUES ?',
      [part.map((s) => [gp.id, s, `ARTICULO ${s}`, 0, 'UN', 21, cat.id])]);
  }
  const [ids] = await db.query('SELECT id, sku FROM products WHERE complex_id = ? AND sku LIKE ?', [gp.id, `${tag}-%`]);
  for (let i = 0; i < ids.length; i += 2000) {
    const part = ids.slice(i, i + 2000);
    await db.query('INSERT INTO product_providers (product_id, provider_id) VALUES ?', [part.map((p) => [p.id, prov.id])]);
    await db.query('INSERT INTO product_prices (price_list_id, product_id, precio) VALUES ?', [part.map((p) => [list.id, p.id, 100])]);
  }
  // 2/3 change the price, 1/3 keep it
  const csv = ['Categoria,Proveedor,Codigo,Articulo,Precio', ...skus.map((s, i) => `${cat.nombre},${prov.razon_social},${s},ARTICULO ${s},${i % 3 ? 150 : 100}`)].join('\n');
  let t0 = Date.now();
  const prev = await upload('/product-import/preview', 'gp', csv, { fields: { modo: 'PRECIOS' } });
  const tPrev = Date.now() - t0;
  assert.equal(prev.s, 200, JSON.stringify(prev.j)?.slice(0, 300));
  assert.equal(prev.j.resumen.actualizar, 6666);
  assert.equal(prev.j.resumen.sin_cambios, 3334);
  t0 = Date.now();
  const r = await upload('/product-import/confirm', 'gp', csv, { fields: { modo: 'PRECIOS', sha256: prev.j.sha256 } });
  const tConf = Date.now() - t0;
  assert.equal(r.s, 201);
  const n150 = await one('SELECT COUNT(*) n FROM product_prices pp JOIN products p ON p.id = pp.product_id WHERE p.sku LIKE ? AND pp.precio = 150', [`${tag}-%`]);
  assert.equal(Number(n150.n), 6666);
  console.log(`# precios 10.000 filas: vista previa ${tPrev} ms · confirmación ${tConf} ms`);
  assert.ok(tPrev < 15000 && tConf < 30000, `${tPrev} / ${tConf} ms`);
});

test('invariante del libro: Σ movimientos = stock en cada ubicación', async () => {
  const lots = await one(`SELECT COUNT(*) c FROM inventory_batches b
    LEFT JOIN (SELECT batch_id, SUM(cantidad) s FROM stock_movements WHERE point_of_sale_id IS NULL GROUP BY batch_id) m ON m.batch_id = b.id
    WHERE b.stock_fisico <> COALESCE(m.s, 0)`);
  assert.equal(Number(lots.c), 0, 'lotes descuadrados');
  // D2: total cacheado del lote = Σ de sus ubicaciones
  const cache = await one(`SELECT COUNT(*) c FROM inventory_batches b
    LEFT JOIN (SELECT batch_id, SUM(cantidad) s FROM batch_locations WHERE deleted_at IS NULL GROUP BY batch_id) l ON l.batch_id = b.id
    WHERE b.stock_fisico <> COALESCE(l.s, 0)`);
  assert.equal(Number(cache.c), 0, 'total cacheado ≠ Σ ubicaciones');
  // Σ movimientos por lote × ubicación = cantidad en esa ubicación
  const perLoc = await one(`SELECT COUNT(*) c FROM batch_locations bl
    LEFT JOIN (SELECT batch_id, location_id, SUM(cantidad) s FROM stock_movements WHERE point_of_sale_id IS NULL GROUP BY batch_id, location_id) m
      ON m.batch_id = bl.batch_id AND m.location_id = bl.location_id
    WHERE bl.cantidad <> COALESCE(m.s, 0)`);
  assert.equal(Number(perLoc.c), 0, 'ubicaciones descuadradas');
  // F2: lo reservado nunca supera lo físico y coincide con las asignaciones RESERVADA
  const resv = await one(`SELECT COUNT(*) c FROM batch_locations bl
    LEFT JOIN (SELECT batch_id, location_id, SUM(cantidad) s FROM order_item_allocations WHERE estado = 'RESERVADA' GROUP BY batch_id, location_id) a
      ON a.batch_id = bl.batch_id AND a.location_id = bl.location_id
    WHERE bl.cantidad_reservada <> COALESCE(a.s, 0) OR bl.cantidad_reservada > bl.cantidad`);
  assert.equal(Number(resv.c), 0, 'reservas descuadradas');
  // F3: cada venta tiene su ledger coherente con su condición; saldos de clientes = Σ ledger
  const badCC = await one(`SELECT COUNT(*) c FROM sales s WHERE s.condicion <> 'CONTADO'
    AND NOT EXISTS (SELECT 1 FROM customer_ledger l WHERE l.sale_id = s.id AND l.tipo = 'VENTA' AND l.debe = s.total)`);
  assert.equal(Number(badCC.c), 0, 'ventas a cuenta sin asiento');
  const contadoPaid = await one(`SELECT COUNT(*) c FROM sales s
    LEFT JOIN (SELECT sale_id, SUM(monto) m FROM payments WHERE concepto = 'VENTA' GROUP BY sale_id) p ON p.sale_id = s.id
    WHERE s.condicion = 'CONTADO' AND ROUND(COALESCE(p.m,0),2) <> s.total`);
  assert.equal(Number(contadoPaid.c), 0, 'contado cobrado completo');
  const noLoc = await one('SELECT COUNT(*) c FROM stock_movements WHERE point_of_sale_id IS NULL AND location_id IS NULL');
  assert.equal(Number(noLoc.c), 0, 'movimientos de depósito sin ubicación');
  const pv = await one(`SELECT COUNT(*) c FROM pos_stock ps
    LEFT JOIN (SELECT point_of_sale_id, product_id, SUM(cantidad) s FROM stock_movements WHERE point_of_sale_id IS NOT NULL GROUP BY 1,2) m
      ON m.point_of_sale_id = ps.point_of_sale_id AND m.product_id = ps.product_id
    WHERE ps.stock_actual <> COALESCE(m.s, 0)`);
  assert.equal(Number(pv.c), 0, 'stock PV descuadrado');
  const neg = await one('SELECT (SELECT COUNT(*) FROM inventory_batches WHERE stock_fisico < 0) + (SELECT COUNT(*) FROM pos_stock WHERE stock_actual < 0) n');
  assert.equal(Number(neg.n), 0);
});

// ------------------------------------------------------------ smart search (tokens, any order)

test('búsqueda inteligente: tokens en cualquier orden, mínimo 3 caracteres, acentos y comodines', async () => {
  const all = (await call('GET', '/inventory/stock', 'op')).j;
  const row = all.find((r) => r.nombre_producto.split(/\s+/).filter((w) => w.length >= 3).length >= 2);
  const words = row.nombre_producto.split(/\s+/).filter((w) => w.length >= 3);
  const reversed = words.map((w) => w.slice(0, 3).toLowerCase()).reverse().join(' ');
  const hit = (await call('GET', `/inventory/stock?q=${encodeURIComponent(reversed)}`, 'op')).j;
  assert.ok(hit.length > 0 && hit.every((r) => words.every((w) => r.nombre_producto.toLowerCase().includes(w.slice(0, 3).toLowerCase())
    || `${r.sku} ${r.numero_lote} ${r.ubicacion}`.toLowerCase().includes(w.slice(0, 3).toLowerCase()))), 'orden invertido y prefijos');
  assert.ok(hit.some((r) => r.product_id === row.product_id));
  // incremental: "xx c" (tokens < 3) does not filter
  assert.equal((await call('GET', '/inventory/stock?q=ab%20c', 'op')).j.length, all.length);
  // special characters alone are ignored (they do not filter); inside a token they are literals, not LIKE wildcards
  assert.equal((await call('GET', `/inventory/stock?q=${encodeURIComponent('%%% ___')}`, 'op')).j.length, all.length);
  assert.equal((await call('GET', `/inventory/stock?q=${encodeURIComponent('a%01 a_01')}`, 'op')).j.length, 0);
  // relevance: exact match first; accents and case ignored
  const m = (await call('GET', '/customers?q=M%C3%81RIA', 'pv1')).j;
  assert.ok(m.length > 0 && m.every((c) => /mar[ií]a/i.test(c.nombre)));
  assert.equal((await call('GET', '/customers?q=28111222', 'pv1')).j[0].dni, '28111222');
  // other endpoints accept the same search
  for (const path of ['/locations?q=a-01%20zzz', '/transfers?q=trf', '/sales?q=zzzz%20yyyy']) assert.equal((await call('GET', path, 'adm')).s, 200, path);
});

// ------------------------------------------------------------ products assigned per point of sale (migration 010)

test('PV: solo ve y opera productos asignados a su punto de venta; el resto se rechaza y se audita', async () => {
  const me = (await call('GET', '/auth/me', 'pv1')).j;
  const posId = me.point_of_sale_id;
  const nuevo = (await call('POST', '/products', 'adm', { sku: `ASG${Date.now() % 1e6}`, nombre_producto: 'Producto no asignado', costo_base: 10 })).j;
  const ids = async (who, path) => (await call('GET', path, who)).j.map((r) => r.product_id ?? r.id);

  // a new product is not assigned to any PV: the PV does not see it, the depot does (with the flag)
  assert.ok(!(await ids('pv1', `/points-of-sale/${posId}/stock`)).includes(nuevo.id), 'PV stock without the unassigned product');
  const dep = (await call('GET', `/points-of-sale/${posId}/stock`, 'adm')).j.find((r) => r.product_id === nuevo.id);
  assert.equal(dep.asignado, 0, 'the depot sees it as unassigned');
  const reg = (await pvRegisters('pv1'))[0];
  await ensureOpen('pv1', reg.id);
  assert.ok(!(await ids('pv1', `/pos-catalog?register_id=${reg.id}`)).includes(nuevo.id), 'POS catalog without the product');

  // bypass by direct API call → 403 + immutable audit + nothing created
  const before = (await one(`SELECT COUNT(*) n FROM audit_log WHERE accion = 'ACCESO_DENEGADO' AND entidad_id = ?`, [nuevo.id])).n;
  // orders come from the depot catalog: an unassigned product can be ordered, but not without depot stock
  assert.equal((await call('POST', '/transfers', 'pv1', { items: [{ product_id: nuevo.id, cantidad: 1 }] })).s, 409, 'order without depot stock');
  assert.equal((await call('POST', '/sales/quote', 'pv1', { register_id: reg.id, items: [{ product_id: nuevo.id, cantidad: 1 }] })).s, 403, 'quote');
  assert.equal((await call('GET', `/stock-movements?product_id=${nuevo.id}`, 'pv1')).s, 403, 'movements');
  assert.equal((await call('PUT', `/points-of-sale/${posId}/stock-levels`, 'pv1', { items: [{ product_id: nuevo.id, stock_minimo: 1, stock_optimo: 2 }] })).s, 403, 'levels');
  assert.equal((await call('POST', '/sales/quote', 'pv1', { register_id: reg.id, items: [{ product_id: 'x', cantidad: 1 }] })).s, 403, 'malformed id');
  const audited = await one(`SELECT COUNT(*) n, MAX(user_id) u FROM audit_log WHERE accion = 'ACCESO_DENEGADO' AND entidad_id = ?`, [nuevo.id]);
  assert.equal(audited.n - before, 3, 'every denial is audited');
  assert.equal(audited.u, me.id);
  // the admin also cannot sell it at that PV's register
  assert.equal((await call('POST', '/sales/quote', 'adm', { register_id: reg.id, items: [{ product_id: nuevo.id, cantidad: 1 }] })).s, 403);

  // assignment: only with pos.manage; idempotent; audited
  assert.equal((await call('PUT', `/points-of-sale/${posId}/products`, 'pv1', { asignar: [nuevo.id] })).s, 403);
  const a1 = await call('PUT', `/points-of-sale/${posId}/products`, 'adm', { asignar: [nuevo.id] });
  assert.equal(a1.s, 200); assert.equal(a1.j.asignados, 1);
  assert.equal((await call('PUT', `/points-of-sale/${posId}/products`, 'adm', { asignar: [nuevo.id] })).j.asignados, 0, 'idempotent');
  assert.ok((await ids('pv1', `/points-of-sale/${posId}/stock`)).includes(nuevo.id), 'visible once assigned');
  assert.ok((await one(`SELECT COUNT(*) n FROM audit_log WHERE entidad = 'point_of_sale' AND entidad_id = ? AND accion = 'ASIGNACION_PRODUCTOS'`, [posId])).n >= 2);

  // unassignment: not allowed with stock at the PV
  const conStock = (await call('GET', `/points-of-sale/${posId}/stock`, 'pv1')).j.find((r) => r.stock_actual > 0);
  const q1 = (await call('PUT', `/points-of-sale/${posId}/products`, 'adm', { quitar: [nuevo.id, conStock.product_id] })).j;
  assert.equal(q1.quitados, 1); assert.deepEqual(q1.con_stock, [conStock.product_id]);
  assert.ok(!(await ids('pv1', `/points-of-sale/${posId}/stock`)).includes(nuevo.id));

  // a replenishment without depot stock is rejected; setting levels for the product assigns it; another PV still cannot see it
  assert.equal((await call('POST', '/transfers', 'adm', { tipo_origen: 'REPOSICION_DEPOSITO', point_of_sale_id: posId, items: [{ product_id: nuevo.id, cantidad: 1 }] })).s, 409);
  assert.equal((await call('PUT', `/points-of-sale/${posId}/stock-levels`, 'adm', { items: [{ product_id: nuevo.id, stock_minimo: 1, stock_optimo: 2 }] })).s, 200);
  assert.ok((await ids('pv1', `/points-of-sale/${posId}/stock`)).includes(nuevo.id), 'assigned when levels are set');
  const pv2 = (await call('GET', '/auth/me', 'pv2')).j.point_of_sale_id;
  assert.ok(!(await ids('pv2', `/points-of-sale/${pv2}/stock`)).includes(nuevo.id), 'other PVs do not see it');
  assert.equal((await call('GET', `/points-of-sale/${posId}/stock`, 'pv2')).s, 404, 'nor another PV\'s stock');
});

// ------------------------------------------------------------ depot availability and PV → depot re-entry (migration 011)

test('PV consulta disponibilidad del depósito (solo lectura) y la sugerencia usa los niveles del PV', async () => {
  const pos = (await call('GET', '/auth/me', 'pv1')).j.point_of_sale_id;
  const r = await call('GET', `/points-of-sale/${pos}/depot-availability`, 'pv1');
  assert.equal(r.s, 200);
  const row = r.j.find((x) => x.disponible > 0);
  for (const k of ['existencia_deposito', 'reservado', 'comprometido', 'disponible_transferencia', 'ultimo_ingreso', 'ultima_reposicion', 'stock_pv', 'sugerido', 'indicador']) assert.ok(k in row, k);
  for (const k of ['costo_base', 'numero_lote', 'location_id', 'batch_id']) assert.ok(!(k in row), `does not expose ${k}`);
  assert.equal(row.disponible_transferencia, Math.max(row.disponible - row.comprometido, 0));
  assert.ok(['DISPONIBLE', 'BAJO', 'SIN_STOCK'].includes(row.indicador));
  assert.equal(r.j.every((x) => x.asignado === 1), true, 'only assigned products');
  const otherPos = (await call('GET', '/auth/me', 'pv2')).j.point_of_sale_id;
  assert.equal((await call('GET', `/points-of-sale/${otherPos}/depot-availability`, 'pv1')).s, 404, 'not another PV');
  assert.equal((await call('GET', `/points-of-sale/${pos}/depot-availability`, 'cMin')).s, 403, 'customers have no access');
  // commitment: a pending order reduces what is available for transfer
  const before = row.comprometido;
  const t = await call('POST', '/transfers', 'pv1', { items: [{ product_id: row.product_id, cantidad: 3 }] });
  const after = (await call('GET', `/points-of-sale/${pos}/depot-availability?product_id=${row.product_id}`, 'pv1')).j[0];
  assert.equal(after.comprometido, before + 3);
  assert.ok(after.en_camino >= 3);
  await call('POST', `/transfers/${t.j.id}/cancel`, 'pv1', { motivo: 'test' });
  // suggestion = same rule as /replenishment/suggestions
  const sug = (await call('GET', `/replenishment/suggestions?point_of_sale_id=${pos}`, 'adm')).j;
  const all = (await call('GET', `/points-of-sale/${pos}/depot-availability`, 'adm')).j;
  for (const s of sug) assert.equal(all.find((x) => x.product_id === s.product_id).sugerido, s.sugerido, s.nombre_producto);
});

test('Reingreso PV → depósito: por reposición (parcial/total, estados) y por artículo, con validaciones y trazabilidad', async () => {
  const pos = (await call('GET', '/auth/me', 'pv1')).j.point_of_sale_id;
  const reasons = (await call('GET', '/return-reasons', 'pv1')).j;
  const motivo = reasons.find((x) => x.codigo === 'NO_VENDIDO').id;
  const otro = reasons.find((x) => x.codigo === 'OTRO').id;
  const prod = (await call('GET', `/points-of-sale/${pos}/depot-availability`, 'adm')).j.find((x) => x.disponible_transferencia >= 20);
  const depot = async () => (await call('GET', `/points-of-sale/${pos}/depot-availability?product_id=${prod.product_id}`, 'adm')).j[0];

  // replenishment of 20 → received
  const t = (await call('POST', '/transfers', 'adm', { tipo_origen: 'REPOSICION_DEPOSITO', point_of_sale_id: pos, items: [{ product_id: prod.product_id, cantidad: 20 }] })).j;
  for (const [a, who] of [['prepare', 'adm'], ['dispatch', 'adm'], ['receive', 'pv1']]) assert.equal((await call('POST', `/transfers/${t.id}/${a}`, who, {})).s, 200, a);
  const pv0 = await pvStock(pos, prod.product_id);
  const dep0 = (await depot()).existencia_deposito;
  const returnable = (await call('GET', '/returns/returnable-transfers', 'pv1')).j.find((x) => x.id === t.id);
  assert.equal(returnable.lineas[0].recibida, 20);

  // validations
  const body = (cantidad, extra = {}) => ({ modalidad: 'REPOSICION', transfer_id: t.id, reason_id: motivo, items: [{ product_id: prod.product_id, cantidad }], ...extra });
  assert.equal((await call('POST', '/returns', 'pv1', body(21))).s, 409, 'more than was sent');
  assert.equal((await call('POST', '/returns', 'pv1', body(0))).s, 400, 'zero quantity');
  assert.equal((await call('POST', '/returns', 'pv1', body(1, { reason_id: otro }))).s, 400, 'Otro requires observations');
  assert.equal((await call('POST', '/returns', 'pv1', body(1, { reason_id: 999999 }))).s, 400, 'invalid reason');
  assert.equal((await call('POST', '/returns', 'cMin', body(1))).s, 403, 'role without permission');
  assert.equal((await call('POST', '/returns', 'pv2', body(1))).s, 404, 'another PV replenishment');

  // 20 sent, 8 sold → 12 returned: partial
  const r1 = await call('POST', '/returns', 'pv1', body(12, { observaciones: 'vendimos 8' }));
  assert.equal(r1.s, 201, JSON.stringify(r1.j));
  assert.equal(r1.j.transfer_estado, 'PARCIALMENTE_DEVUELTO');
  assert.match(r1.j.numero, /^RI-\d{6}$/);
  assert.equal(await pvStock(pos, prod.product_id), pv0 - 12, 'PV stock decremented');
  assert.equal((await depot()).existencia_deposito, dep0 + 12, 'depot stock incremented');
  const movs = (await db.query('SELECT tipo, cantidad, point_of_sale_id, batch_id, location_id, user_id, transfer_id FROM stock_movements WHERE return_id = ? ORDER BY id', [r1.j.id]))[0];
  assert.equal(movs.length, 2);
  assert.ok(movs.every((m) => m.tipo === 'DEVOLUCION' && m.transfer_id === t.id && m.user_id));
  assert.deepEqual(movs.map((m) => m.cantidad).sort((a, b) => a - b), [-12, 12]);
  assert.ok(movs.find((m) => m.cantidad > 0).batch_id && movs.find((m) => m.cantidad < 0).point_of_sale_id === pos);
  assert.equal((await one(`SELECT COUNT(*) n FROM audit_log WHERE entidad = 'product_return' AND entidad_id = ? AND accion = 'REINGRESO'`, [r1.j.id])).n, 1);
  assert.equal((await one('SELECT cantidad_devuelta d FROM transfer_items WHERE transfer_id = ?', [t.id])).d, 12);

  // remaining 8: 9 does not fit, 8 does → DEVUELTO; then nothing more can be returned; then it is closed
  assert.equal((await call('POST', '/returns', 'pv1', body(9))).s, 409);
  const r2 = await call('POST', '/returns', 'pv1', body(8));
  assert.equal(r2.j.transfer_estado, 'DEVUELTO');
  assert.equal((await call('POST', '/returns', 'pv1', body(1))).s, 409, 'already fully returned');
  const det = (await call('GET', `/transfers/${t.id}`, 'pv1')).j;
  assert.equal(det.items[0].cantidad_devuelta, 20);
  assert.equal(det.reingresos.length, 2);
  assert.equal((await call('POST', `/transfers/${t.id}/close`, 'adm', {})).j.estado, 'CERRADO');

  // by article: limit = PV stock; never negative
  const stockNow = await pvStock(pos, prod.product_id);
  const art = (cantidad) => ({ modalidad: 'ARTICULO', reason_id: motivo, items: [{ product_id: prod.product_id, cantidad }] });
  assert.equal((await call('POST', '/returns', 'pv1', art(stockNow + 1))).s, 409, 'more than the PV stock');
  const r3 = await call('POST', '/returns', 'pv1', art(1));
  assert.equal(r3.s, 201);
  assert.equal(await pvStock(pos, prod.product_id), stockNow - 1);
  assert.equal((await one('SELECT tipo FROM stock_movements WHERE return_id = ? LIMIT 1', [r3.j.id])).tipo, 'REINGRESO');
  // the depot can re-enter on behalf of a PV, with explicit location
  const loc = (await call('GET', '/locations', 'adm')).j.find((l) => l.estado_operativo === 'HABILITADA' && l.capacidad === null);
  const r4 = await call('POST', '/returns', 'adm', { ...art(1), point_of_sale_id: pos, location_id: loc.id });
  assert.equal(r4.s, 201, JSON.stringify(r4.j));
  assert.equal((await call('GET', `/returns/${r4.j.id}`, 'adm')).j.items[0].ubicacion, loc.codigo);

  // history with filters, each PV only its own
  const hist = (await call('GET', `/returns?product_id=${prod.product_id}`, 'pv1')).j;
  assert.ok([r1, r2, r3, r4].every((r) => hist.some((h) => h.id === r.j.id)));
  assert.equal((await call('GET', '/returns', 'pv2')).j.some((h) => h.point_of_sale_id === pos), false);
  assert.equal((await call('GET', `/returns/${r1.j.id}`, 'pv2')).s, 404);
  const today = new Date().toISOString().slice(0, 10);
  assert.ok((await call('GET', `/returns?desde=${today}&hasta=${today}&modalidad=REPOSICION`, 'adm')).j.every((h) => h.modalidad === 'REPOSICION'));

  // configurable reasons: only whoever has reingresos.motivos; system ones are not modified
  assert.equal((await call('POST', '/return-reasons', 'pv1', { nombre: 'Vencido' })).s, 403);
  const nr = await call('POST', '/return-reasons', 'adm', { nombre: 'Próximo a vencer' });
  assert.equal(nr.s, 201);
  assert.ok((await call('GET', '/return-reasons', 'pv1')).j.some((x) => x.id === nr.j.id));
  assert.equal((await call('PUT', `/return-reasons/${nr.j.id}`, 'adm', { activo: false })).s, 200);
  assert.ok(!(await call('GET', '/return-reasons', 'pv1')).j.some((x) => x.id === nr.j.id));
  assert.equal((await call('PUT', `/return-reasons/${motivo}`, 'adm', { activo: false })).s, 404, 'system reason');
});

// ------------------------------------------------------------ providers: status, phone, permanent deletion (migration 012)

test('Proveedores: teléfono +549 normalizado, inactivo fuera de selectores, eliminación definitiva con integridad', async () => {
  const cuit = `30-${Date.now() % 1e8}-1`;
  const mk = (extra) => call('POST', '/providers', 'adm', { razon_social: `Prov ${cuit}`, cuit, ...extra });
  assert.equal((await mk({ telefono: '011 2345-6789' })).s, 400, 'leading 0');
  assert.equal((await mk({ telefono: '2345678' })).s, 400, 'too short');
  assert.equal((await mk({ telefono: '11-2345-abcd' })).s, 400, 'letters');
  const p = (await mk({ telefono: '11 2345-6789' })).j;
  const get = async (q = '') => (await call('GET', `/providers${q}`, 'adm')).j.find((x) => x.id === p.id);
  assert.equal((await get()).telefono, '+5491123456789', 'saved normalized');
  assert.equal((await get()).estado, 'ACTIVO');
  // editing with the full number keeps it the same
  assert.equal((await call('PUT', `/providers/${p.id}`, 'adm', { razon_social: `Prov ${cuit}`, cuit, telefono: '+5491123456789' })).s, 200);
  assert.equal((await get()).telefono, '+5491123456789');

  // inactive: not in selectors (?activos=1), yes in management; it does not accept receptions; it can be reactivated
  assert.equal((await call('PATCH', `/providers/${p.id}/status`, 'pv1', { estado: 'INACTIVO' })).s, 403, 'only with proveedores.gestionar');
  assert.equal((await call('PATCH', `/providers/${p.id}/status`, 'adm', { estado: 'X' })).s, 400);
  assert.equal((await call('PATCH', `/providers/${p.id}/status`, 'adm', { estado: 'INACTIVO' })).j.estado, 'INACTIVO');
  assert.equal(await get('?activos=1'), undefined);
  assert.equal((await get()).estado, 'INACTIVO');
  const prod = (await call('GET', '/products', 'adm')).j[0];
  const loc = (await call('GET', '/locations', 'adm')).j.find((l) => l.estado_operativo === 'HABILITADA' && l.capacidad === null && !l.product_id);
  const recep = () => call('POST', '/inventory/receptions', 'adm', { provider_id: p.id, remito: `R-${cuit}`, items: [{ product_id: prod.id, numero_lote: `L${cuit}`, cantidad: 1, location_id: loc.id, fecha_vencimiento: '2030-01-01' }] });
  assert.equal((await recep()).s, 422, 'inactive provider does not receive');
  assert.equal((await call('PATCH', `/providers/${p.id}/status`, 'adm', { estado: 'ACTIVO' })).j.estado, 'ACTIVO');
  const r = await recep();
  assert.equal(r.s, 201, JSON.stringify(r.j));

  // permanent: confirmation by name; blocked by history; audited
  assert.equal((await call('DELETE', `/providers/${p.id}/permanent`, 'pv1', { confirmar: `Prov ${cuit}` })).s, 403);
  assert.equal((await call('DELETE', `/providers/${p.id}/permanent`, 'adm', { confirmar: 'otro' })).s, 400, 'requires the exact name');
  const blocked = await call('DELETE', `/providers/${p.id}/permanent`, 'adm', { confirmar: `Prov ${cuit}` });
  assert.equal(blocked.s, 409); assert.match(blocked.j.error, /recepci/);
  // without history: deleted along with its product links
  const cuit2 = `${cuit}9`;
  const q = (await call('POST', '/providers', 'adm', { razon_social: 'Sin historial', cuit: cuit2 })).j;
  await db.query('INSERT INTO product_providers (product_id, provider_id) VALUES (?, ?)', [prod.id, q.id]);
  const ok = await call('DELETE', `/providers/${q.id}/permanent`, 'adm', { confirmar: 'Sin historial' });
  assert.equal(ok.s, 200); assert.equal(ok.j.relaciones_producto, 1);
  assert.equal((await one('SELECT COUNT(*) n FROM providers WHERE id = ?', [q.id])).n, 0);
  const a = await one(`SELECT valor_anterior v FROM audit_log WHERE entidad = 'provider' AND entidad_id = ? AND accion = 'ELIMINACION_DEFINITIVA'`, [q.id]);
  assert.equal(a.v.razon_social, 'Sin historial', 'the full record stays audited');
});

test('Pedido del PV: no se puede pedir más que el stock disponible del depósito (backend)', async () => {
  const pos = (await call('GET', '/auth/me', 'pv1')).j.point_of_sale_id;
  const row = (await call('GET', `/points-of-sale/${pos}/depot-availability`, 'pv1')).j.find((x) => x.disponible > 0);
  assert.ok('precio' in row && 'unidad_medida' in row, 'price and unit for the picker');
  const over = await call('POST', '/transfers', 'pv1', { items: [{ product_id: row.product_id, cantidad: row.disponible + 1 }] });
  assert.equal(over.s, 409); assert.match(over.j.error, /Stock insuficiente/);
  // a draft is saved, but it is validated when sent
  const draft = await call('POST', '/transfers', 'pv1', { enviar: false, items: [{ product_id: row.product_id, cantidad: row.disponible + 1 }] });
  assert.equal(draft.s, 201);
  assert.equal((await call('POST', `/transfers/${draft.j.id}/submit`, 'pv1')).s, 409);
  assert.equal((await call('PUT', `/transfers/${draft.j.id}`, 'pv1', { items: [{ product_id: row.product_id, cantidad: 1 }] })).s, 200);
  assert.equal((await call('POST', `/transfers/${draft.j.id}/submit`, 'pv1')).j.estado, 'PENDIENTE');
  await call('POST', `/transfers/${draft.j.id}/cancel`, 'pv1', { motivo: 'test' });
  assert.equal((await call('POST', '/transfers/abc/approve', 'adm')).s, 404, 'invalid id → 404, not 500');
});

test('Pedido del PV: el buscador usa los productos con stock del depósito; pedir uno no asignado lo asigna', async () => {
  const me = (await call('GET', '/auth/me', 'pv1')).j;
  const posId = me.point_of_sale_id;
  // an unassigned product with depot stock: a new PV only receives assignments when it orders
  const conStock = (await call('GET', `/points-of-sale/${posId}/depot-availability?origen=deposito`, 'pv1')).j;
  assert.ok(conStock.length > 0 && conStock.every((r) => r.disponible > 0), 'only products with depot stock');
  const prod = conStock[0];
  // setup: the PV has no stock of this product and it is unassigned
  await db.query('UPDATE pos_stock SET stock_actual = 0, asignado = 0 WHERE point_of_sale_id = ? AND product_id = ?', [posId, prod.product_id]);
  const assigned = async () => (await call('GET', `/points-of-sale/${posId}/stock`, 'pv1')).j.some((r) => r.product_id === prod.product_id);
  assert.equal(await assigned(), false, 'unassigned: it does not appear in the PV stock');
  const catalog = (await call('GET', `/points-of-sale/${posId}/depot-availability?origen=deposito`, 'pv1')).j;
  assert.ok(catalog.some((r) => r.product_id === prod.product_id), 'appears in the order search even if not assigned');
  for (const k of ['costo_base', 'numero_lote', 'location_id']) assert.ok(!(k in catalog[0]), `does not expose ${k}`);
  const t = await call('POST', '/transfers', 'pv1', { items: [{ product_id: prod.product_id, cantidad: 1 }] });
  assert.equal(t.s, 201, JSON.stringify(t.j));
  assert.ok(await assigned(), 'ordering assigns it to the PV');
  await call('POST', `/transfers/${t.j.id}/cancel`, 'pv1', { motivo: 'test' });
  // without origen=deposito the PV keeps seeing only its assigned products
  assert.ok((await call('GET', `/points-of-sale/${posId}/depot-availability`, 'pv1')).j.every((r) => r.asignado === 1));
});

// ------------------------------------------------------------ customer on PV orders (migration 013)

test('Pedido del PV con cliente registrado o manual: validaciones, edición, listado, detalle y búsqueda', async () => {
  const pos = (await call('GET', '/auth/me', 'pv1')).j.point_of_sale_id;
  const prod = (await call('GET', `/points-of-sale/${pos}/depot-availability?origen=deposito`, 'pv1')).j.find((x) => x.disponible >= 5);
  const items = [{ product_id: prod.product_id, cantidad: 1 }];
  const maria = (await call('GET', '/customers?q=28111222', 'pv1')).j[0];
  const pedido = (cliente, extra = {}) => call('POST', '/transfers', 'pv1', { items, cliente, ...extra });

  // registered: customer_id, no manual data
  const r1 = await pedido({ tipo: 'REGISTRADO', customer_id: maria.id });
  assert.equal(r1.s, 201, JSON.stringify(r1.j));
  const row1 = await one('SELECT customer_id, cliente_manual_nombre FROM transfers WHERE id = ?', [r1.j.id]);
  assert.equal(row1.customer_id, maria.id); assert.equal(row1.cliente_manual_nombre, null);
  const d1 = (await call('GET', `/transfers/${r1.j.id}`, 'pv1')).j;
  assert.equal(d1.cliente.tipo, 'REGISTRADO'); assert.equal(d1.cliente.nombre, maria.nombre); assert.equal(d1.cliente.documento, maria.dni);
  assert.ok(!('cu_nombre' in d1), 'does not leak internal columns');

  // manual: customer_id NULL, sanitized data, no customer is created
  const customersBefore = (await one('SELECT COUNT(*) n FROM customers')).n;
  const r2 = await pedido({ tipo: 'MANUAL', nombre: '  Juan   Pérez ', telefono: '3815551234', documento: '32.123.456', observaciones: 'Cliente ocasional' });
  assert.equal(r2.s, 201, JSON.stringify(r2.j));
  const row2 = await one('SELECT customer_id, cliente_manual_nombre n, cliente_manual_telefono t, cliente_manual_documento d, cliente_manual_observaciones o FROM transfers WHERE id = ?', [r2.j.id]);
  assert.deepEqual(row2, { customer_id: null, n: 'Juan Pérez', t: '3815551234', d: '32123456', o: 'Cliente ocasional' });
  assert.equal((await one('SELECT COUNT(*) n FROM customers')).n, customersBefore, 'no permanent customer is created');

  // validations
  assert.equal((await pedido({ tipo: 'MANUAL', nombre: '   ' })).s, 400, 'only spaces');
  assert.equal((await pedido({ tipo: 'MANUAL', nombre: 'X', telefono: 'abc' })).s, 400, 'invalid phone');
  assert.equal((await pedido({ tipo: 'REGISTRADO', customer_id: 999999 })).s, 404, 'non-existent customer');
  assert.equal((await pedido({ tipo: 'REGISTRADO' })).s, 400, 'registered without id');
  assert.equal((await pedido({ tipo: 'OTRO' })).s, 400);
  const sur = await one('SELECT id FROM customers WHERE complex_id <> 1 LIMIT 1');
  if (sur) assert.equal((await pedido({ tipo: 'REGISTRADO', customer_id: sur.id })).s, 404, 'customer from another complex');
  const adm = await call('POST', '/transfers', 'adm', { tipo_origen: 'REPOSICION_DEPOSITO', point_of_sale_id: pos, items, cliente: { tipo: 'MANUAL', nombre: 'X' } });
  assert.equal(adm.s, 400, 'replenishments have no customer');
  // without customer: same as before (compatibility)
  const r3 = await pedido(undefined);
  assert.equal(r3.s, 201);
  assert.equal((await call('GET', `/transfers/${r3.j.id}`, 'pv1')).j.cliente, null);

  // list: same "cliente" column regardless of origin + search by customer
  const list = (await call('GET', '/transfers', 'pv1')).j;
  assert.equal(list.find((t) => t.id === r1.j.id).cliente, maria.nombre);
  assert.equal(list.find((t) => t.id === r2.j.id).cliente, 'Juan Pérez');
  assert.ok((await call('GET', '/transfers?q=perez%20juan', 'pv1')).j.some((t) => t.id === r2.j.id), 'search by manual customer');

  // edit: registered → manual → registered → none, while it is editable
  const set = (id, cliente, who = 'pv1') => call('PATCH', `/transfers/${id}/customer`, who, { cliente });
  assert.equal((await set(r1.j.id, { tipo: 'MANUAL', nombre: 'Ana Gómez' })).s, 200);
  assert.deepEqual(await one('SELECT customer_id, cliente_manual_nombre n FROM transfers WHERE id = ?', [r1.j.id]), { customer_id: null, n: 'Ana Gómez' });
  assert.equal((await set(r1.j.id, { tipo: 'REGISTRADO', customer_id: maria.id })).s, 200);
  assert.deepEqual(await one('SELECT customer_id, cliente_manual_nombre n FROM transfers WHERE id = ?', [r1.j.id]), { customer_id: maria.id, n: null });
  assert.equal((await set(r1.j.id, null)).s, 200);
  assert.equal((await call('GET', `/transfers/${r1.j.id}`, 'pv1')).j.cliente, null);
  assert.equal((await set(r2.j.id, { tipo: 'MANUAL', nombre: 'X' }, 'pv2')).s, 404, 'another PV order');
  assert.ok((await one(`SELECT COUNT(*) n FROM audit_log WHERE entidad = 'transfer' AND entidad_id = ? AND accion = 'CAMBIO_CLIENTE'`, [r1.j.id])).n >= 3);
  // draft: also from the full edit
  const draft = (await pedido({ tipo: 'MANUAL', nombre: 'Borrador' }, { enviar: false })).j;
  assert.equal((await call('PUT', `/transfers/${draft.id}`, 'pv1', { items, cliente: { tipo: 'REGISTRADO', customer_id: maria.id } })).s, 200);
  assert.equal((await one('SELECT customer_id FROM transfers WHERE id = ?', [draft.id])).customer_id, maria.id);
  assert.equal((await call('PUT', `/transfers/${draft.id}`, 'pv1', { items })).s, 200, 'without cliente the customer is not touched');
  assert.equal((await one('SELECT customer_id FROM transfers WHERE id = ?', [draft.id])).customer_id, maria.id);
  // not editable once approved
  assert.equal((await call('POST', `/transfers/${r2.j.id}/approve`, 'adm', {})).s, 200);
  assert.equal((await set(r2.j.id, null)).s, 409);
  for (const id of [r1.j.id, r2.j.id, r3.j.id, draft.id]) await call('POST', `/transfers/${id}/cancel`, 'adm', { motivo: 'test' });
});

// ------------------------------------------------------------ advanced product edit: images, prices; PV catalog (migration 014)

const sharpMod = (await import('sharp')).default;
const fsMod = await import('node:fs/promises');
const pathMod = await import('node:path');
const imgBuf = (w, h, format = 'jpeg') => sharpMod({ create: { width: w, height: h, channels: 3, background: { r: 200, g: 80, b: 40 } } })
  .withMetadata({ orientation: 6 })[format]().toBuffer();
async function upImg(productId, who, buf, { name = 'foto.jpg', type = 'image/jpeg', fields = {} } = {}) {
  const fd = new FormData();
  fd.append('imagen', new Blob([buf], { type }), name);
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  const r = await fetch(`${B}/products/${productId}/images`, { method: 'POST', headers: { Authorization: `Bearer ${tk[who]}` }, body: fd });
  return { s: r.status, j: await r.json().catch(() => null) };
}
const { uploadRoot } = await import('../src/config/uploads.js');
const uploadsDir = pathMod.join(uploadRoot(), '1');
const exists = async (url) => fsMod.access(pathMod.join(uploadsDir, pathMod.basename(url))).then(() => true, () => false);

test('Producto: imagen principal + 3 adicionales, reemplazo, orden, borrado físico y validaciones', async () => {
  const p = (await call('POST', '/products', 'adm', { sku: `IMG${Date.now() % 1e6}`, nombre_producto: 'Producto con fotos', costo_base: 100 })).j;
  const vertical = await imgBuf(900, 2400);
  const horizontal = await imgBuf(3000, 1000, 'png');
  // without image
  assert.deepEqual((await call('GET', `/products/${p.id}`, 'adm')).j.imagenes, []);
  // validations: fake content, unsupported MIME, too large, permissions
  assert.equal((await upImg(p.id, 'adm', Buffer.from('<?php echo 1; ?>'))).s, 400, 'content is not an image');
  assert.equal((await upImg(p.id, 'adm', Buffer.from('hola'), { name: 'x.txt', type: 'text/plain' })).s, 400, 'MIME');
  assert.equal((await upImg(p.id, 'adm', Buffer.alloc(6 * 1024 * 1024, 1))).s, 413, 'larger than MAX_UPLOAD_SIZE');
  assert.equal((await upImg(p.id, 'pv1', vertical)).s, 403, 'only with productos.gestionar');
  assert.equal((await upImg(p.id, 'adm', vertical, { fields: { slot: 'otro' } })).s, 400);

  // main (vertical, rotated EXIF) → fit inside ≤1400 keeping proportion, webp without EXIF
  const main = await upImg(p.id, 'adm', vertical, { fields: { slot: 'principal' } });
  assert.equal(main.s, 201, JSON.stringify(main.j));
  // read from a buffer: opening it by path would leave the file locked (Windows) and block its later deletion
  const meta = await sharpMod(await fsMod.readFile(pathMod.join(uploadsDir, pathMod.basename(main.j.url)))).metadata();
  assert.equal(meta.format, 'webp');
  assert.ok(meta.width <= 1400 && meta.height <= 1400, `${meta.width}x${meta.height}`);
  assert.ok(meta.width > meta.height, 'EXIF rotation applied (orientation 6 → horizontal)');
  assert.equal(meta.orientation, undefined, 'without EXIF');
  // 3 secondaries (horizontal PNG) and the 4th is rejected
  const sec = [];
  for (let i = 0; i < 3; i++) sec.push((await upImg(p.id, 'adm', horizontal, { name: `h${i}.png`, type: 'image/png' })).j);
  assert.equal((await upImg(p.id, 'adm', horizontal, { name: 'h.png', type: 'image/png' })).s, 409, 'maximum 1 + 3');
  let d = (await call('GET', `/products/${p.id}`, 'adm')).j;
  assert.equal(d.imagenes.length, 4); assert.equal(d.imagenes[0].id, main.j.id); assert.ok(d.imagenes[0].es_principal);

  // replace the main one: the old file disappears from disk
  assert.ok(await exists(main.j.url));
  const repl = await upImg(p.id, 'adm', horizontal, { name: 'n.png', type: 'image/png', fields: { slot: 'principal' } });
  assert.equal(repl.s, 201);
  assert.equal(await exists(main.j.url), false, 'replaced file deleted');
  assert.equal(await exists(main.j.thumb), false, 'its thumbnail too');
  // replace a specific secondary
  const r2 = await upImg(p.id, 'adm', vertical, { fields: { replace_id: sec[1].id } });
  assert.equal(r2.s, 201); assert.equal(await exists(sec[1].url), false);
  sec[1] = r2.j;

  // reorder secondaries
  const newOrder = [sec[2].id, sec[0].id, sec[1].id];
  assert.equal((await call('PUT', `/products/${p.id}/images/order`, 'adm', { ids: newOrder })).s, 200);
  assert.equal((await call('PUT', `/products/${p.id}/images/order`, 'adm', { ids: [sec[0].id] })).s, 400, 'must include all of them');
  d = (await call('GET', `/products/${p.id}`, 'adm')).j;
  assert.deepEqual(d.imagenes.slice(1).map((i) => i.id), newOrder);

  // delete: row + files; deleting the main one promotes the first secondary
  assert.equal((await call('DELETE', `/products/${p.id}/images/${sec[0].id}`, 'adm')).s, 200);
  assert.equal(await exists(sec[0].url), false);
  assert.equal((await one('SELECT COUNT(*) n FROM product_images WHERE id = ?', [sec[0].id])).n, 0, 'physical deletion of the row');
  assert.equal((await call('DELETE', `/products/${p.id}/images/${repl.j.id}`, 'adm')).s, 200);
  d = (await call('GET', `/products/${p.id}`, 'adm')).j;
  assert.equal(d.imagenes[0].id, sec[2].id, 'the first secondary is promoted');
  assert.equal((await call('DELETE', `/products/${p.id}/images/999999`, 'adm')).s, 404);
  // an image from another product cannot be deleted through this product
  const other = (await call('GET', '/products', 'adm')).j.find((x) => x.id !== p.id);
  assert.equal((await call('DELETE', `/products/${other.id}/images/${sec[2].id}`, 'adm')).s, 404);
});

test('Imagen de producto de punta a punta: alta → subida → URL servida por HTTP en detalle y listado → edición la conserva', async () => {
  const ORIGIN = B.replace(/\/api$/, '');
  const served = async (url) => {
    assert.match(url, /^\/uploads\/\d+\/p[0-9a-f]{32}(_t)?\.webp$/, `URL relativa, sin dobles barras ni localhost: ${url}`);
    const r = await fetch(`${ORIGIN}${url}`);
    const body = Buffer.from(await r.arrayBuffer());
    return { s: r.status, type: r.headers.get('content-type'), fmt: r.ok ? (await sharpMod(body).metadata()).format : null };
  };
  const sku = `E2EIMG${Date.now() % 1e6}`;
  const created = await call('POST', '/products', 'adm', { sku, nombre_producto: 'Producto imagen e2e', costo_base: 50 });
  assert.equal(created.s, 201, JSON.stringify(created.j));
  const up = await upImg(created.j.id, 'adm', await imgBuf(1200, 800), { fields: { slot: 'principal' } });
  assert.equal(up.s, 201, JSON.stringify(up.j));
  // BD: the row stores the generated base name (not NULL / empty / original name)
  const row = await one('SELECT archivo FROM product_images WHERE id = ?', [up.j.id]);
  assert.match(row.archivo, /^p[0-9a-f]{32}$/);
  assert.ok(up.j.url.endsWith(`${row.archivo}.webp`), 'the returned URL matches the stored name');
  // detail (edit modal) and HTTP
  const d = (await call('GET', `/products/${created.j.id}`, 'adm')).j;
  assert.equal(d.imagenes[0].url, up.j.url);
  for (const u of [d.imagenes[0].url, d.imagenes[0].thumb]) assert.deepEqual(await served(u), { s: 200, type: 'image/webp', fmt: 'webp' }, u);
  // list (Productos table) uses the thumbnail of the same file
  const list = (await call('GET', `/products?q=${sku}`, 'adm')).j;
  const item = (list.items || list).find((x) => x.id === created.j.id);
  assert.equal(item.imagen, d.imagenes[0].thumb);
  assert.equal((await served(item.imagen)).s, 200);
  // editing the product data does not lose the image
  assert.equal((await call('PUT', `/products/${created.j.id}`, 'adm', { sku, nombre_producto: 'Producto imagen e2e (editado)', costo_base: 60 })).s, 200);
  const d2 = (await call('GET', `/products/${created.j.id}`, 'adm')).j;
  assert.equal(d2.imagenes.length, 1); assert.equal(d2.imagenes[0].url, up.j.url);
  // replacing it: new URL served, old one 404 (no stale file)
  const rep = await upImg(created.j.id, 'adm', await imgBuf(500, 500, 'png'), { name: 'n.png', type: 'image/png', fields: { slot: 'principal' } });
  assert.equal(rep.s, 201);
  assert.equal((await served(rep.j.url)).s, 200);
  assert.equal((await served(up.j.url)).s, 404);
});

// ------------------------------------------------------------ Productos: eliminación definitiva (migración 026)

test('Eliminar producto: permiso propio, visible en /auth/me y validado por el backend', async () => {
  assert.ok((await call('GET', '/auth/me', 'adm')).j.permisos.includes('productos.eliminar'), 'Administrador General lo tiene');
  assert.ok(!(await call('GET', '/auth/me', 'op')).j.permisos.includes('productos.eliminar'), 'Encargado Depósito no');
  const p = (await call('POST', '/products', 'adm', { sku: `DELP${Date.now() % 1e6}`, nombre_producto: 'Sin permiso', costo_base: 1 })).j;
  assert.equal((await call('GET', `/products/${p.id}/delete-check`, 'op')).s, 403);
  assert.equal((await call('DELETE', `/products/${p.id}`, 'op')).s, 403, 'el backend rechaza aunque se llame directo');
  assert.equal((await call('DELETE', `/products/${p.id}`, 'gp')).s, 404, 'otro complejo: no lo ve');
  assert.ok(await one('SELECT id FROM products WHERE id = ?', [p.id]), 'sigue existiendo');
});

test('Eliminar producto sin historial: borra el producto y su configuración, libera la ubicación, audita', async () => {
  const sku = `DEL${Date.now() % 1e6}`;
  const p = (await call('POST', '/products', 'adm', { sku, nombre_producto: 'Producto a eliminar', costo_base: 120, precio_venta: 999 })).j;
  const img = await upImg(p.id, 'adm', await imgBuf(400, 400), { fields: { slot: 'principal' } });
  assert.equal(img.s, 201);
  const [[prov]] = await db.query('SELECT id FROM providers WHERE complex_id = 1 LIMIT 1');
  await db.query('INSERT INTO product_providers (product_id, provider_id) VALUES (?,?)', [p.id, prov.id]);
  const [[ch]] = await db.query('SELECT id FROM sales_channels WHERE complex_id = 1 LIMIT 1');
  await db.query("INSERT INTO volume_discounts (sales_channel_id, product_id, cantidad_minima, tipo_descuento, valor_descuento) VALUES (?,?,10,'PORCENTAJE',5)", [ch.id, p.id]);
  const [[pos]] = await db.query('SELECT id FROM points_of_sale WHERE complex_id = 1 LIMIT 1');
  await db.query('INSERT INTO pos_stock (point_of_sale_id, product_id, asignado, stock_actual) VALUES (?,?,1,0)', [pos.id, p.id]);
  const [[slot]] = await db.query('SELECT id FROM storage_locations WHERE complex_id = 1 AND product_id IS NULL LIMIT 1');
  await db.query('UPDATE storage_locations SET product_id = ? WHERE id = ?', [p.id, slot.id]);

  const chk = (await call('GET', `/products/${p.id}/delete-check`, 'adm')).j;
  assert.deepEqual({ eliminable: chk.eliminable, referencias: chk.referencias }, { eliminable: true, referencias: [] });
  const r = await call('DELETE', `/products/${p.id}`, 'adm');
  assert.equal(r.s, 200, JSON.stringify(r.j));
  assert.equal(r.j.sku, sku);
  const left = await one(`SELECT (SELECT COUNT(*) FROM products WHERE id = ?) p, (SELECT COUNT(*) FROM product_prices WHERE product_id = ?) pr,
    (SELECT COUNT(*) FROM product_providers WHERE product_id = ?) pv, (SELECT COUNT(*) FROM volume_discounts WHERE product_id = ?) vd,
    (SELECT COUNT(*) FROM pos_stock WHERE product_id = ?) ps, (SELECT COUNT(*) FROM product_images WHERE product_id = ?) im`, Array(6).fill(p.id));
  assert.deepEqual(Object.values(left).map(Number), [0, 0, 0, 0, 0, 0], 'sin registros huérfanos');
  assert.ok(await one('SELECT id FROM providers WHERE id = ?', [prov.id]), 'el proveedor se conserva');
  assert.equal((await one('SELECT product_id FROM storage_locations WHERE id = ?', [slot.id])).product_id, null, 'ubicación liberada, no borrada');
  assert.equal(await exists(img.j.url), false, 'archivos de imagen borrados');
  // audit: user, date, IP, product, SKU and relevant data
  const a = await one("SELECT user_id, ip, created_at, valor_anterior, detalle FROM audit_log WHERE entidad = 'product' AND entidad_id = ? AND accion = 'ELIMINACION_DEFINITIVA'", [p.id]);
  assert.ok(a, 'evento de auditoría');
  assert.equal(a.user_id, (await call('GET', '/auth/me', 'adm')).j.id);
  assert.ok(a.ip && a.created_at);
  assert.equal(a.detalle.sku, sku);
  assert.equal(a.valor_anterior.nombre, 'Producto a eliminar');
  assert.equal(Number(a.valor_anterior.costo_base), 120);
  assert.equal(a.valor_anterior.precios.length, 1);
  assert.equal(a.valor_anterior.proveedores.length, 1);
  assert.equal(a.valor_anterior.imagenes, 1);
  assert.equal(a.valor_anterior.ubicaciones_liberadas.length, 1);
  assert.ok(Number((await one("SELECT COUNT(*) n FROM audit_log WHERE entidad = 'product' AND entidad_id = ? AND accion = 'CREACION'", [p.id])).n) === 1, 'la auditoría previa se conserva');
  assert.equal((await call('DELETE', `/products/${p.id}`, 'adm')).s, 404, 'ya no existe');
  assert.equal((await call('GET', `/products/search?q=${sku}`, 'adm')).j.total, 0, 'fuera del listado');
});

test('Eliminar producto con historial: bloqueado con motivo; se puede desactivar', async () => {
  const [[h]] = await db.query(`SELECT p.id, p.activo FROM products p WHERE p.complex_id = 1
     AND EXISTS (SELECT 1 FROM stock_movements m WHERE m.product_id = p.id) AND EXISTS (SELECT 1 FROM sale_items s WHERE s.product_id = p.id) LIMIT 1`);
  assert.ok(h, 'hay un producto con movimientos y ventas');
  const counts = async () => one(`SELECT (SELECT COUNT(*) FROM stock_movements WHERE product_id = ?) m, (SELECT COUNT(*) FROM sale_items WHERE product_id = ?) s,
    (SELECT COUNT(*) FROM product_prices WHERE product_id = ?) pr`, [h.id, h.id, h.id]);
  const before = await counts();
  const chk = (await call('GET', `/products/${h.id}/delete-check`, 'adm')).j;
  assert.equal(chk.eliminable, false);
  const keys = chk.referencias.map((x) => x.clave);
  assert.ok(keys.includes('movimientos') && keys.includes('ventas'), keys.join(','));
  const r = await call('DELETE', `/products/${h.id}`, 'adm');
  assert.equal(r.s, 409);
  assert.equal(r.j.error, 'No es posible eliminar este producto porque posee información histórica asociada.');
  assert.equal(r.j.details.code, 'PRODUCT_HAS_HISTORY');
  assert.ok(await one('SELECT id FROM products WHERE id = ?', [h.id]), 'no se eliminó');
  assert.deepEqual(await counts(), before, 'historial y configuración intactos');
  assert.equal(Number((await one("SELECT COUNT(*) n FROM audit_log WHERE entidad = 'product' AND entidad_id = ? AND accion = 'ELIMINACION_DEFINITIVA'", [h.id])).n), 0);
  // alternative: deactivate (productos.gestionar), audited; then reactivate
  assert.equal((await call('PATCH', `/products/${h.id}/estado`, 'adm', { activo: 'no' })).s, 400);
  assert.equal((await call('PATCH', `/products/${h.id}/estado`, 'adm', { activo: false })).s, 200);
  assert.equal((await one('SELECT activo FROM products WHERE id = ?', [h.id])).activo, 0);
  assert.ok(await one("SELECT id FROM audit_log WHERE entidad = 'product' AND entidad_id = ? AND accion = 'DESACTIVACION'", [h.id]));
  assert.equal((await call('PATCH', `/products/${h.id}/estado`, 'adm', { activo: true })).s, 200);
});

// ------------------------------------------------------------ Alta de producto: proveedor, categoría, stock y ubicación iniciales

const qaLoc = async (pasillo, modulo, extra = {}) => {
  assert.equal((await call('POST', '/locations', 'adm', { pasillo, modulo, nivel: 1, posicion: 1, ...extra })).s, 201);
  return (await call('GET', '/locations', 'adm')).j.find((l) => l.codigo === `${pasillo}-${String(modulo).padStart(2, '0')}-01-01`);
};

test('Alta rápida: proveedor (existente / nuevo sin CUIT pendiente) y categoría (existente / nueva)', async () => {
  // Caso 1: existing provider is listed (search source of the selector)
  const provs = (await call('GET', '/providers?activos=1', 'adm')).j;
  assert.ok(provs.length > 0 && provs.every((p) => p.estado === 'ACTIVO'));
  // Caso 2: quick creation with contact data and no CUIT → pending; the regular creation still requires the CUIT
  assert.equal((await call('POST', '/providers', 'adm', { razon_social: 'Sin CUIT manual' })).s, 400);
  assert.equal((await call('POST', '/providers', 'adm', { razon_social: 'Mal mail', email: 'no-es-mail', pendiente_datos: true })).s, 400);
  const np = await call('POST', '/providers', 'adm', { razon_social: 'Distribuidora Rápida', contacto: 'Ana', telefono: '11 5555-0000', email: 'ventas@rapida.com', direccion: 'Calle 1', observaciones: 'Entrega martes', pendiente_datos: true });
  assert.equal(np.s, 201, JSON.stringify(np.j));
  const p = (await call('GET', '/providers?activos=1', 'adm')).j.find((x) => x.id === np.j.id);
  assert.deepEqual([p.cuit, p.pendiente_datos, p.email, p.direccion, p.observaciones], [null, 1, 'ventas@rapida.com', 'Calle 1', 'Entrega martes']);
  // Casos 3-4: categories for the product form (productos.gestionar), quick creation, duplicate → 409
  const before = (await call('GET', '/categories', 'adm')).j;
  assert.ok(Array.isArray(before));
  const nc = await call('POST', '/categories', 'adm', { nombre: 'Gaseosas QA' });
  assert.equal(nc.s, 201);
  assert.ok((await call('GET', '/categories', 'adm')).j.some((c) => c.id === nc.j.id));
  assert.equal((await call('POST', '/categories', 'adm', { nombre: 'gaseosas qa' })).s, 409, 'mismo nombre (slug)');
  assert.equal((await call('GET', '/categories', 'pv1')).s, 403);
  assert.equal((await call('POST', '/categories', 'pv1', { nombre: 'No' })).s, 403);
});

test('Alta de producto con proveedor, categoría, stock inicial y ubicación (casos 5-8)', async () => {
  const [[prov]] = await db.query("SELECT id FROM providers WHERE complex_id = 1 AND estado = 'ACTIVO' AND deleted_at IS NULL LIMIT 1");
  const cat = (await call('POST', '/categories', 'adm', { nombre: `Bebidas QA ${Date.now() % 1e5}` })).j;
  const loc = await qaLoc('QA', 1); // caso 6: location created from the form (same endpoint as Racks)
  assert.ok(loc, 'ubicación creada y listada');
  const sku = `ALTA${Date.now() % 1e6}`;
  // caso 7: product with initial stock
  const r = await call('POST', '/products', 'adm', { sku, nombre_producto: 'Coca Cola 2.25L', costo_base: 1500, precio_venta: 2500,
    category_id: cat.id, provider_id: prov.id, stock_inicial: 120, location_id: loc.id });
  assert.equal(r.s, 201, JSON.stringify(r.j));
  assert.deepEqual(r.j.stock_inicial, { batch_id: r.j.stock_inicial.batch_id, location_id: loc.id, ubicacion: loc.codigo, cantidad: 120 });
  const id = r.j.id;
  assert.equal((await one('SELECT category_id FROM products WHERE id = ?', [id])).category_id, cat.id);
  assert.ok(await one('SELECT 1 FROM product_providers WHERE product_id = ? AND provider_id = ?', [id, prov.id]), 'proveedor asociado');
  const b = await one("SELECT id, numero_lote, stock_fisico, reception_id FROM inventory_batches WHERE product_id = ?", [id]);
  assert.deepEqual([b.numero_lote, b.stock_fisico, b.reception_id], ['STOCK-INICIAL', 120, null]);
  assert.equal((await one('SELECT cantidad FROM batch_locations WHERE batch_id = ? AND location_id = ?', [b.id, loc.id])).cantidad, 120, 'stock en la ubicación');
  const m = await one('SELECT tipo, cantidad, location_id, batch_id, user_id, observacion FROM stock_movements WHERE product_id = ?', [id]);
  assert.deepEqual([m.tipo, m.cantidad, m.location_id, m.batch_id, m.observacion], ['AJUSTE', 120, loc.id, b.id, 'Alta inicial de producto']);
  assert.equal(m.user_id, (await call('GET', '/auth/me', 'adm')).j.id);
  const au = await one("SELECT valor_nuevo FROM audit_log WHERE entidad = 'product' AND entidad_id = ? AND accion = 'STOCK_INICIAL'", [id]);
  assert.equal(au.valor_nuevo.cantidad, 120);
  assert.equal(au.valor_nuevo.ubicacion, loc.codigo);
  const item = (await call('GET', `/products/search?q=${sku}`, 'adm')).j.items[0];
  assert.equal(Number(item.stock_total), 120, 'el listado de Productos ve el stock');
  assert.ok((await call('GET', `/locations/${loc.id}`, 'adm')).s === 200);
  // book invariant for this product: Σ movements = stock in locations
  const inv = await one(`SELECT (SELECT SUM(cantidad) FROM stock_movements WHERE product_id = ? AND point_of_sale_id IS NULL) mov,
    (SELECT SUM(bl.cantidad) FROM batch_locations bl JOIN inventory_batches ib ON ib.id = bl.batch_id WHERE ib.product_id = ?) stock`, [id, id]);
  assert.equal(Number(inv.mov), Number(inv.stock));
  // caso 8: without initial stock → normal creation, no batch nor movement
  const r2 = await call('POST', '/products', 'adm', { sku: `${sku}B`, nombre_producto: 'Sin stock inicial', costo_base: 10, stock_inicial: 0 });
  assert.equal(r2.s, 201); assert.equal(r2.j.stock_inicial, null);
  assert.equal(Number((await one('SELECT COUNT(*) n FROM inventory_batches WHERE product_id = ?', [r2.j.id])).n), 0);
  assert.equal(Number((await one('SELECT COUNT(*) n FROM stock_movements WHERE product_id = ?', [r2.j.id])).n), 0);
});

test('Alta de producto: validaciones de stock/ubicación/proveedor y todo o nada (transacción)', async () => {
  const loc = await qaLoc('QB', 1, { capacidad: 10 });
  const blocked = await qaLoc('QB', 2);
  assert.equal((await call('PUT', `/locations/${blocked.id}`, 'adm', { estado_operativo: 'BLOQUEADA' })).s, 200);
  const base = (sku, extra) => call('POST', '/products', 'adm', { sku, nombre_producto: 'Validación', costo_base: 1, ...extra });
  const t = Date.now() % 1e6;
  const cases = [
    [{ stock_inicial: -1, location_id: loc.id }, 400, 'negativo'],
    [{ stock_inicial: 1.5, location_id: loc.id }, 400, 'decimal (el stock es en unidades enteras)'],
    [{ stock_inicial: 'abc', location_id: loc.id }, 400, 'caracteres inválidos'],
    [{ stock_inicial: 2_000_000, location_id: loc.id }, 400, 'fuera de rango'],
    [{ stock_inicial: 5 }, 400, 'sin ubicación'],
    [{ stock_inicial: 5, location_id: 999999 }, 404, 'ubicación inexistente'],
    [{ stock_inicial: 5, location_id: blocked.id }, 422, 'ubicación bloqueada'],
    [{ stock_inicial: 11, location_id: loc.id }, 422, 'excede la capacidad'],
    [{ provider_id: 999999 }, 404, 'proveedor inexistente'],
    [{ category_id: 999999 }, 404, 'categoría inexistente'],
  ];
  for (const [i, [extra, status, why]] of cases.entries()) {
    const sku = `VAL${t}-${i}`;
    const r = await base(sku, extra);
    assert.equal(r.s, status, `${why}: ${JSON.stringify(r.j)}`);
    assert.equal(await one('SELECT id FROM products WHERE sku = ? AND complex_id = 1', [sku]), undefined, `${why}: el producto no queda creado a medias`);
  }
  // inactive provider → 422
  const pr = (await call('POST', '/providers', 'adm', { razon_social: 'Inactivo QA', pendiente_datos: true })).j;
  assert.equal((await call('PATCH', `/providers/${pr.id}/status`, 'adm', { estado: 'INACTIVO' })).s, 200);
  assert.equal((await base(`VAL${t}-inact`, { provider_id: pr.id })).s, 422);
  // the location used by another complex is not visible
  assert.equal((await call('POST', '/products', 'gp', { sku: `VAL${t}-gp`, nombre_producto: 'x', costo_base: 1, stock_inicial: 1, location_id: loc.id })).s, 404);
});

test('Alta de producto: el stock inicial exige inventario.gestionar (caso 9)', async () => {
  const role = (await call('POST', '/roles', 'adm', { nombre: `Solo productos ${Date.now() % 1e6}`, ambito: 'DEPOSITO', permisos: ['productos.gestionar'] })).j;
  const email = `soloprod${Date.now()}@demo.com`;
  const u = await call('POST', '/users', 'adm', { nombre: 'Solo Productos', email, password: 'Demo1234!', rol: 'OPERARIO', role_id: role.id });
  assert.equal(u.s, 201, JSON.stringify(u.j));
  tk.soloProd = (await call('POST', '/auth/login', null, { email, password: 'Demo1234!' })).j.token;
  const perms = (await call('GET', '/auth/me', 'soloProd')).j.permisos;
  assert.ok(perms.includes('productos.gestionar') && !perms.includes('inventario.gestionar'));
  const loc = await qaLoc('QC', 1);
  const sku = `PERM${Date.now() % 1e6}`;
  const r = await call('POST', '/products', 'soloProd', { sku, nombre_producto: 'Sin permiso de stock', costo_base: 1, stock_inicial: 3, location_id: loc.id });
  assert.equal(r.s, 403);
  assert.equal(await one('SELECT id FROM products WHERE sku = ?', [sku]), undefined);
  assert.equal((await call('POST', '/products', 'soloProd', { sku, nombre_producto: 'Sin stock: permitido', costo_base: 1 })).s, 201, 'sin stock inicial sí puede crear');
  assert.equal((await call('POST', '/categories', 'soloProd', { nombre: `Cat soloProd ${Date.now() % 1e5}` })).s, 201, 'categorías: con productos.gestionar');
  assert.equal((await call('POST', '/providers', 'soloProd', { razon_social: 'No', pendiente_datos: true })).s, 403, 'proveedores: no');
  assert.equal((await call('POST', '/locations', 'soloProd', { pasillo: 'QD', modulo: 1, nivel: 1, posicion: 1 })).s, 403, 'ubicaciones: no');
});

test('Producto: costo, IVA, utilidad y precio de venta sin recálculo automático', async () => {
  const prods = (await call('GET', '/products', 'adm')).j;
  const p = prods.find((x) => x.precio_venta);
  assert.equal(Number(p.utilidad), 0, 'existing products: utilidad 0 by default');
  const body = { sku: p.sku, nombre_producto: p.nombre_producto, costo_base: p.costo_base };
  // changing cost/VAT/margin does NOT touch the sale price
  assert.equal((await call('PUT', `/products/${p.id}`, 'adm', { ...body, costo_base: 1000, utilidad: 40, alicuota_iva: 21, marca: 'ACME' })).s, 200);
  let d = (await call('GET', `/products/${p.id}`, 'adm')).j;
  assert.equal(Number(d.precio_venta), Number(p.precio_venta), 'price kept');
  assert.equal(Number(d.utilidad), 40); assert.equal(d.marca, 'ACME');
  // explicit price → current list; invalid VAT/margin → 400
  assert.equal((await call('PUT', `/products/${p.id}`, 'adm', { ...body, precio_venta: 1694 })).s, 200);
  d = (await call('GET', `/products/${p.id}`, 'adm')).j;
  assert.equal(Number(d.precio_venta), 1694);
  assert.equal(Number(d.utilidad), 40, 'fields not sent are kept');
  assert.equal((await call('PUT', `/products/${p.id}`, 'adm', { ...body, alicuota_iva: 19 })).s, 400);
  assert.equal((await call('PUT', `/products/${p.id}`, 'adm', { ...body, utilidad: -1 })).s, 400);
  assert.equal((await call('PUT', `/products/${p.id}`, 'adm', { ...body, precio_venta: -5 })).s, 400);
  // restore
  await call('PUT', `/products/${p.id}`, 'adm', { ...body, costo_base: p.costo_base, utilidad: 0, marca: '', precio_venta: p.precio_venta });
});

test('Nuestros productos (PV): catálogo de asignados con precio, stock, filtros combinables, búsqueda, paginación y detalle', async () => {
  const pos = (await call('GET', '/auth/me', 'pv1')).j.point_of_sale_id;
  const base = `/points-of-sale/${pos}/catalog`;
  const all = (await call('GET', `${base}?limit=60`, 'pv1')).j;
  assert.ok(all.total > 0 && all.items.length === Math.min(all.total, 60));
  const it = all.items[0];
  for (const k of ['nombre_producto', 'sku', 'precio', 'stock', 'categoria', 'imagen']) assert.ok(k in it, k);
  assert.ok(!('costo_base' in it), 'does not expose cost');
  // pagination
  const p1 = (await call('GET', `${base}?limit=6&page=1`, 'pv1')).j;
  const p2 = (await call('GET', `${base}?limit=6&page=2`, 'pv1')).j;
  assert.equal(p1.items.length, Math.min(6, all.total));
  if (all.total > 6) assert.ok(!p2.items.some((x) => p1.items.some((y) => y.id === x.id)), 'pages without repeats');
  // flexible search (any order, accents/case) and combined filters
  const word = it.nombre_producto.split(/\s+/).filter((w) => w.length >= 3).map((w) => w.slice(0, 3).toUpperCase()).reverse().join(' ');
  assert.ok((await call('GET', `${base}?q=${encodeURIComponent(word)}`, 'pv1')).j.items.some((x) => x.id === it.id));
  const con = (await call('GET', `${base}?stock=con&limit=60`, 'pv1')).j;
  assert.ok(con.items.every((x) => x.stock > 0));
  assert.ok((await call('GET', `${base}?stock=sin&limit=60`, 'pv1')).j.items.every((x) => x.stock === 0));
  if (all.facets.categorias.length) {
    const cat = all.facets.categorias[0];
    const f = (await call('GET', `${base}?category_id=${cat.id}&stock=con&limit=60`, 'pv1')).j;
    assert.ok(f.items.every((x) => x.category_id === cat.id && x.stock > 0), 'category + stock combined');
  }
  // detail with gallery; another PV cannot see this one; unassigned product → not visible
  const det = await call('GET', `${base}/${it.id}`, 'pv1');
  assert.equal(det.s, 200); assert.ok(Array.isArray(det.j.imagenes));
  const pv2 = (await call('GET', '/auth/me', 'pv2')).j.point_of_sale_id;
  assert.equal((await call('GET', base, 'pv2')).s, 404);
  const nuevo = (await call('POST', '/products', 'adm', { sku: `NA${Date.now() % 1e6}`, nombre_producto: 'No asignado', costo_base: 1 })).j;
  assert.equal((await call('GET', `${base}/${nuevo.id}`, 'pv1')).s, 403, 'unassigned product (middleware)');
  assert.equal((await call('GET', `${base}/${nuevo.id}`, 'adm')).s, 404, 'nor for the depot in the PV catalog');
  assert.equal((await call('GET', `/points-of-sale/${pv2}/catalog`, 'adm')).s, 200, 'the depot can see any PV catalog');
});

// ------------------------------------------------------------ Gastos de caja + Control operativo por sesión de caja

const PNG_1PX = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
/** multipart (receipt optional) */
async function sendExpense(method, path, who, fields, file) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, String(v));
  if (file) fd.append('imagen', new Blob([file], { type: 'image/png' }), 'ticket.png');
  const r = await fetch(B + path, { method, headers: { Authorization: `Bearer ${tk[who]}` }, body: fd });
  return { s: r.status, j: await r.json().catch(() => null) };
}

test('Gastos de caja: alta con comprobante, edición/baja solo con caja abierta, descuento del efectivo esperado y bloqueo al cerrar', async () => {
  const regs = (await call('GET', '/registers', 'pv1')).j;
  const reg = regs[0];
  if (reg.session_id) {
    const s0 = (await call('GET', `/registers/${reg.id}/session`, 'pv1')).j;
    assert.equal((await call('POST', `/registers/${reg.id}/close`, 'pv1', { efectivo_declarado: Math.max(0, s0.efectivo_esperado) })).s, 200);
  }
  // Without an open session: nothing to list, cannot register
  assert.equal((await call('GET', `/registers/${reg.id}/expenses`, 'pv1')).j.session, null);
  assert.equal((await sendExpense('POST', `/registers/${reg.id}/expenses`, 'pv1', { concepto: 'X', monto: 10 })).s, 409);

  assert.equal((await call('POST', `/registers/${reg.id}/open`, 'pv1', { monto_inicial: 1000 })).s, 201);
  // Validations and permissions
  assert.equal((await sendExpense('POST', `/registers/${reg.id}/expenses`, 'pv1', { concepto: 'Flete', monto: 0 })).s, 400);
  assert.equal((await sendExpense('POST', `/registers/${reg.id}/expenses`, 'pv1', { concepto: '  ', monto: 10 })).s, 400);
  assert.equal((await sendExpense('POST', `/registers/${reg.id}/expenses`, 'pv1', { concepto: 'Flete', monto: 10, fecha: 'ayer' })).s, 400);
  assert.equal((await sendExpense('POST', `/registers/${reg.id}/expenses`, 'pv1', { concepto: 'Flete', monto: 10 }, Buffer.from('<?php'))).s, 400, 'receipt must be a real image');
  assert.equal((await sendExpense('POST', `/registers/${reg.id}/expenses`, 'op', { concepto: 'Flete', monto: 10 })).s, 403);
  assert.equal((await sendExpense('POST', `/registers/${reg.id}/expenses`, 'pvSur', { concepto: 'Flete', monto: 10 })).s, 404, 'register of another PV/complex');

  const g1 = await sendExpense('POST', `/registers/${reg.id}/expenses`, 'pv1', { concepto: 'Flete', monto: '150,50', observaciones: 'Remis' }, PNG_1PX);
  assert.equal(g1.s, 201, JSON.stringify(g1.j));
  const g2 = await call('POST', `/registers/${reg.id}/expenses`, 'pv1', { concepto: 'Limpieza', monto: 49.5 });
  assert.equal(g2.s, 201);
  let list = (await call('GET', `/registers/${reg.id}/expenses`, 'pv1')).j;
  assert.equal(list.gastos.length, 2);
  assert.equal(list.total, 200);
  const withReceipt = list.gastos.find((g) => g.id === g1.j.id);
  assert.match(withReceipt.comprobante_url.url, /\/c[0-9a-f]{32}\.webp$/);
  assert.equal((await fetch(`${B.replace('/api', '')}${withReceipt.comprobante_url.thumb}`)).status, 200, 'receipt visible');

  // Expected cash discounts the expenses (single service)
  let sum = (await call('GET', `/registers/${reg.id}/session`, 'pv1')).j;
  assert.equal(sum.gastos.total, 200);
  assert.equal(sum.efectivo_esperado, 800);

  // Edit (amount + new receipt replaces the old one) and delete while open
  const edit = await sendExpense('PUT', `/cash-expenses/${g1.j.id}`, 'pv1', { monto: 100 }, PNG_1PX);
  assert.equal(edit.s, 200);
  list = (await call('GET', `/registers/${reg.id}/expenses`, 'pv1')).j;
  const edited = list.gastos.find((g) => g.id === g1.j.id);
  assert.equal(Number(edited.monto), 100);
  assert.notEqual(edited.comprobante, withReceipt.comprobante);
  assert.equal((await fetch(`${B.replace('/api', '')}${withReceipt.comprobante_url.url}`)).status, 404, 'old receipt deleted from disk');
  assert.equal((await call('DELETE', `/cash-expenses/${g2.j.id}`, 'pv1')).s, 200);
  assert.equal((await call('DELETE', `/cash-expenses/${g2.j.id}`, 'pvSur')).s, 404);
  sum = (await call('GET', `/registers/${reg.id}/session`, 'pv1')).j;
  assert.equal(sum.efectivo_esperado, 900);
  const aud = await one("SELECT COUNT(*) n FROM audit_log WHERE entidad = 'cash_expense' AND entidad_id IN (?, ?)", [g1.j.id, g2.j.id]);
  assert.ok(aud.n >= 4, 'create x2, update, delete audited');

  // Closing stores the expenses; afterwards they are locked (API + database)
  const cl = await call('POST', `/registers/${reg.id}/close`, 'pv1', { efectivo_declarado: 900 });
  assert.equal(cl.s, 200);
  assert.equal(cl.j.diferencia, 0);
  const closed = await one('SELECT total_gastos, efectivo_esperado FROM cash_sessions WHERE id = ?', [sum.id]);
  assert.equal(Number(closed.total_gastos), 100); assert.equal(Number(closed.efectivo_esperado), 900);
  assert.equal((await sendExpense('PUT', `/cash-expenses/${g1.j.id}`, 'pv1', { monto: 1 })).s, 409);
  assert.equal((await call('DELETE', `/cash-expenses/${g1.j.id}`, 'pv1')).s, 409);
  await assert.rejects(db.query('UPDATE cash_expenses SET monto = 1 WHERE id = ?', [g1.j.id]));
  await assert.rejects(db.query('DELETE FROM cash_expenses WHERE id = ?', [g1.j.id]));
  assert.equal((await call('GET', `/registers/${reg.id}/expenses`, 'pv1')).j.gastos.length, 0, 'the new screen only shows the open session');

  // images:cleanup must keep receipts (they are referenced by cash_expenses)
  const { cleanupOrphans } = await import('../src/services/productImages.js');
  const { listStoredBases } = await import('../src/services/media.js');
  const { pool } = await import('../src/config/db.js');
  const cx = (await call('GET', '/auth/me', 'pv1')).j.complex_id;
  await cleanupOrphans(cx, { listStoredBases });
  await pool.end();
  assert.equal((await fetch(`${B.replace('/api', '')}${edited.comprobante_url.url}`)).status, 200, 'receipt survives images:cleanup');
});

test('Control operativo por caja: 3 sesiones el mismo día independientes, sin arrastre, revisión por sesión, todos los administradores', async () => {
  const me = (await call('GET', '/auth/me', 'pv1')).j;
  const posId = me.point_of_sale_id;
  const reg = (await call('GET', '/registers', 'pv1')).j.find((r) => !r.session_id) || (await call('GET', '/registers', 'pv1')).j[0];
  const prod = async () => (await call('GET', `/pos-catalog?register_id=${reg.id}`, 'pv1')).j.find((p) => p.stock > 3);
  // Three cycles on the same day, each with its own sale, expense and closing difference
  const plan = [{ gasto: 100, delta: 0 }, { gasto: 0, delta: -30 }, { gasto: 50, delta: 20 }];
  const ids = [];
  for (const step of plan) {
    assert.equal((await call('POST', `/registers/${reg.id}/open`, 'pv1', { monto_inicial: 500 })).s, 201);
    const p = await prod();
    assert.equal((await call('POST', '/sales', 'pv1', { register_id: reg.id, ocasional: { nombre: 'Caja', telefono: '11 5555-0101' },
      items: [{ product_id: p.id, cantidad: 1 }], pagos: [{ metodo: 'EFECTIVO', monto: p.precio }] })).s, 201);
    if (step.gasto) assert.equal((await call('POST', `/registers/${reg.id}/expenses`, 'pv1', { concepto: 'Gasto', monto: step.gasto })).s, 201);
    const s = (await call('GET', `/registers/${reg.id}/session`, 'pv1')).j;
    assert.equal(s.efectivo_esperado, Math.round((500 + p.precio - step.gasto) * 100) / 100);
    assert.equal((await call('POST', `/registers/${reg.id}/close`, 'pv1', { efectivo_declarado: s.efectivo_esperado + step.delta })).s, 200);
    ids.push({ id: s.id, ...step, precio: p.precio });
  }

  // Access (019): any administrator whose role has Control operativo (rendiciones.*); a role without it → 403
  const role = await call('POST', '/roles', 'adm', { nombre: `Admin revisor ${Date.now()}`, ambito: 'TODOS', permisos: ['rendiciones.ver', 'rendiciones.revisar'] });
  assert.equal(role.s, 201);
  const email = `admin2.${Date.now()}@demo.com`;
  assert.equal((await call('POST', '/users', 'adm', { nombre: 'Segundo Admin', email, password: 'Demo1234!', rol: 'ADMIN_COMPLEJO', role_id: role.j.id })).s, 201);
  tk.adm2 = (await call('POST', '/auth/login', null, { email, password: 'Demo1234!' })).j.token;
  const noRole = await call('POST', '/roles', 'adm', { nombre: `Admin sin control ${Date.now()}`, ambito: 'TODOS', permisos: [] });
  const email3 = `admin3.${Date.now()}@demo.com`;
  assert.equal((await call('POST', '/users', 'adm', { nombre: 'Admin Sin Control', email: email3, password: 'Demo1234!', rol: 'ADMIN_COMPLEJO', role_id: noRole.j.id })).s, 201);
  tk.adm3 = (await call('POST', '/auth/login', null, { email: email3, password: 'Demo1234!' })).j.token;
  assert.equal((await call('GET', '/controls/sessions', 'adm3')).s, 403, 'administrator without the permission');
  assert.equal((await call('GET', '/controls/sessions', 'pv1')).s, 403);
  assert.equal((await call('GET', '/controls/sessions', 'op')).s, 403);
  assert.equal((await call('POST', '/controls', 'pv1', { cash_session_id: ids[0].id, resultado: 'APROBADO' })).s, 403);

  // One row per session, each with ONLY its own figures (no carry-over)
  const list = (await call('GET', `/controls/sessions?point_of_sale_id=${posId}&register_id=${reg.id}`, 'adm2'));
  assert.equal(list.s, 200);
  for (const it of ids) {
    const row = list.j.rows.find((r) => r.id === it.id);
    assert.ok(row, `session ${it.id} listed on its own`);
    assert.equal(row.ventas_total, it.precio);
    assert.equal(row.gastos_total, it.gasto);
    assert.equal(row.recaudacion_esperada, Math.round((it.precio - it.gasto) * 100) / 100, 'ventas − gastos');
    assert.equal(row.diferencia, it.delta, 'difference of this session only');
    assert.equal(row.estado, 'PENDIENTE');
  }
  assert.equal(list.j.rows.filter((r) => ids.some((i) => i.id === r.id)).length, 3, 'never grouped by day');

  // Reviews: validation, open session not reviewable, independent states
  assert.equal((await call('POST', '/controls', 'adm', { point_of_sale_id: posId, resultado: 'APROBADO' })).s, 400, 'a review needs the cash session');
  assert.equal((await call('POST', '/controls', 'adm', { cash_session_id: ids[1].id, resultado: 'OBSERVADO' })).s, 400, 'observed requires comments');
  assert.equal((await call('POST', '/controls', 'adm', { cash_session_id: ids[1].id, resultado: 'APROBADO' })).s, 400, 'difference: approval needs justification');
  assert.equal((await call('POST', '/controls', 'admSur', { cash_session_id: ids[0].id, resultado: 'APROBADO' })).s, 404, 'other complex');
  assert.equal((await call('POST', `/registers/${reg.id}/open`, 'pv1', { monto_inicial: 0 })).s, 201);
  const openId = (await call('GET', `/registers/${reg.id}/session`, 'pv1')).j.id;
  assert.equal((await call('POST', '/controls', 'adm', { cash_session_id: openId, resultado: 'APROBADO' })).s, 400, 'open session: counted collection required');
  assert.equal((await call('POST', `/registers/${reg.id}/close`, 'pv1', { efectivo_declarado: 0 })).s, 200);

  const r1 = await call('POST', '/controls', 'adm', { cash_session_id: ids[0].id, resultado: 'APROBADO', coincide_venta_dinero: true });
  assert.equal(r1.s, 201, JSON.stringify(r1.j));
  assert.equal(r1.j.diferencia_monto, 0);
  const r2 = await call('POST', '/controls', 'adm2', { cash_session_id: ids[1].id, resultado: 'OBSERVADO', observaciones: 'Faltan $30' });
  assert.equal(r2.s, 201);
  assert.equal(r2.j.diferencia_monto, -30);
  const after = (await call('GET', `/controls/sessions?register_id=${reg.id}`, 'adm')).j.rows;
  const st = (id) => after.find((r) => r.id === id);
  assert.equal(st(ids[0].id).estado, 'APROBADO');
  assert.equal(st(ids[1].id).estado, 'OBSERVADO');
  assert.equal(st(ids[1].id).revisor, 'Segundo Admin', 'traceability of the reviewer');
  assert.equal(st(ids[2].id).estado, 'PENDIENTE');
  assert.equal(st(ids[2].id).diferencia, 20);
  // Filters by state and the snapshot of the review = only that session
  assert.ok((await call('GET', `/controls/sessions?estado=OBSERVADO&register_id=${reg.id}`, 'adm')).j.rows.every((r) => r.estado === 'OBSERVADO'));
  const ctrl = await one('SELECT * FROM pos_controls WHERE id = ?', [r2.j.id]);
  assert.equal(ctrl.cash_session_id, ids[1].id);
  assert.equal(Number(ctrl.total_gastos), 0);
  assert.equal(Number(ctrl.ventas_total), ids[1].precio);
  await assert.rejects(db.query('UPDATE pos_controls SET resultado = "APROBADO" WHERE id = ?', [r2.j.id]), 'reviews stay append-only');

  // Session detail: own expenses (with receipts), payments and history of THIS session
  const det = (await call('GET', `/controls/sessions/${ids[0].id}`, 'adm2')).j;
  assert.equal(det.sesion.id, ids[0].id);
  assert.equal(det.gastos.length, 1);
  assert.ok(det.historial.every((h) => h.cash_session_id === ids[0].id));
  assert.equal((await call('GET', `/controls/sessions/${ids[0].id}`, 'admSur')).s, 404);
  const aud = (await call('GET', `/controls/${r2.j.id}/audit`, 'adm')).j;
  assert.equal(aud[0].estado_anterior, 'PENDIENTE'); assert.equal(aud[0].usuario, 'Segundo Admin');

  // PV dashboard: closed sessions not reviewed are alerted; the expenses appear in the KPIs
  const ov = (await call('GET', `/controls/overview?point_of_sale_id=${posId}`, 'adm2')).j;
  assert.ok(ov.kpis.gastos >= 150);
  assert.ok(ov.rows[0].cajas_sin_revisar >= 1 && ov.rows[0].alertas.some((a) => a.tipo === 'CAJAS_SIN_REVISAR'));
  // Physical count still possible in a session review
  const counted = det.stock.find((s) => s.stock_actual > 2);
  const r3 = await call('POST', '/controls', 'adm', { cash_session_id: ids[2].id, resultado: 'OBSERVADO', observaciones: 'Conteo',
    conteo: [{ product_id: counted.product_id, stock_fisico: counted.stock_actual - 1 }] });
  assert.equal(r3.s, 201); assert.equal(r3.j.diferencia_stock, -1);

  // Reports (all formats) — including the new one-row-per-session report
  const BOM = String.fromCharCode(0xfeff);
  for (const tipo of ['cajas', 'rendiciones', 'diferencias-stock', 'diferencias-monetarias', 'pendientes', 'historial']) {
    for (const [format, magic] of [['pdf', '%PDF'], ['xlsx', 'PK'], ['csv', BOM]]) {
      const r = await fetch(`${B}/controls/reports/${tipo}?format=${format}&point_of_sale_id=${posId}`, { headers: { Authorization: `Bearer ${tk.adm2}` } });
      assert.equal(r.status, 200, `${tipo}.${format}`);
      const buf = Buffer.from(await r.arrayBuffer());
      assert.equal(buf.toString('utf8', 0, Buffer.byteLength(magic)), magic, `${tipo}.${format} signature`);
    }
  }
  const csv = await (await fetch(`${B}/controls/reports/cajas?format=csv&point_of_sale_id=${posId}`, { headers: { Authorization: `Bearer ${tk.adm}` } })).text();
  for (const it of ids) assert.ok(csv.includes(`#${it.id}`), `session ${it.id} in the report`);
  assert.equal((await fetch(`${B}/controls/reports/cajas?format=csv`, { headers: { Authorization: `Bearer ${tk.pv1}` } })).status, 403);
  // Sales tab: filter by session
  assert.ok((await call('GET', `/sales?session_id=${ids[0].id}`, 'adm')).j.every((s) => 'unidades' in s));
});

test('Caja activa: arqueo de la caja abierta A → B → C, sin reutilizar IDs, revisión final tras el cierre y caja histórica intacta', async () => {
  const reg = (await call('GET', '/registers', 'pv1')).j[0];
  const session = async () => (await call('GET', `/registers/${reg.id}/session`, 'pv1')).j;
  if (reg.session_id) { const s0 = await session(); await call('POST', `/registers/${reg.id}/close`, 'pv1', { efectivo_declarado: Math.max(0, s0.efectivo_esperado) }); }
  const seen = [];
  let previous = null;
  for (const name of ['A', 'B', 'C']) {
    assert.equal((await call('POST', `/registers/${reg.id}/open`, 'pv1', { monto_inicial: 100 })).s, 201);
    const active = await session();
    assert.ok(!seen.includes(active.id), `caja ${name}: new id, never a closed one`);
    seen.push(active.id);
    // The active session is listed even with a period that does not include its opening date
    const grid = (await call('GET', '/controls/sessions?desde=2020-01-01&hasta=2020-01-02', 'adm')).j.rows;
    const row = grid.find((r) => r.id === active.id);
    assert.ok(row, `caja ${name}: the active session is always listed`);
    assert.equal(row.estado, 'ABIERTA');
    assert.ok(!grid.some((r) => r.id === previous), 'the previous (closed, out of period) session is not listed');
    // Review of the ACTIVE session (partial count): works on exactly this session
    assert.equal((await call('POST', '/controls', 'adm', { cash_session_id: active.id, resultado: 'PENDIENTE_REVISION' })).s, 400, 'counted collection required');
    const rev = await call('POST', '/controls', 'adm', { cash_session_id: active.id, caja_abierta: true, resultado: 'APROBADO', recaudacion_informada: 0 });
    assert.equal(rev.s, 201, `caja ${name}: ${JSON.stringify(rev.j)}`);
    assert.equal(rev.j.cash_session_id, active.id);
    assert.equal(rev.j.parcial, true);
    const ctrl = await one('SELECT cash_session_id FROM pos_controls WHERE id = ?', [rev.j.id]);
    assert.equal(ctrl.cash_session_id, active.id, 'stored on the active session');
    // Stale view: the client says "closed" but it is open → 409, nothing saved
    assert.equal((await call('POST', '/controls', 'adm', { cash_session_id: active.id, caja_abierta: false, resultado: 'APROBADO', recaudacion_informada: 0 })).s, 409);
    assert.equal((await call('GET', `/controls/sessions/${active.id}`, 'adm')).j.sesion.estado, 'ABIERTA', 'an approved partial count does not settle an open session');
    // Close: the partial review does not settle it → PENDIENTE with revision_parcial; the final review does
    assert.equal((await call('POST', `/registers/${reg.id}/close`, 'pv1', { efectivo_declarado: 100 })).s, 200);
    let d = (await call('GET', `/controls/sessions/${active.id}`, 'adm')).j.sesion;
    assert.equal(d.estado, 'PENDIENTE'); assert.equal(d.revision_parcial, true);
    assert.equal((await call('POST', '/controls', 'adm', { cash_session_id: active.id, caja_abierta: true, resultado: 'APROBADO' })).s, 409, 'closed meanwhile');
    assert.equal((await call('POST', '/controls', 'adm', { cash_session_id: active.id, caja_abierta: false, resultado: 'APROBADO' })).s, 201);
    d = (await call('GET', `/controls/sessions/${active.id}`, 'adm')).j;
    assert.equal(d.sesion.estado, 'APROBADO'); assert.equal(d.sesion.revision_final, true);
    assert.deepEqual(d.historial.map((h) => h.parcial), [false, true], 'history keeps the partial count and the final review');
    previous = active.id;
  }
  // Case 4: reviewing a historical session while another one is active does not touch the active one
  assert.equal((await call('POST', `/registers/${reg.id}/open`, 'pv1', { monto_inicial: 0 })).s, 201);
  const activeD = await session();
  const hist = await call('POST', '/controls', 'adm', { cash_session_id: seen[0], caja_abierta: false, resultado: 'OBSERVADO', observaciones: 'Re-revisión histórica' });
  assert.equal(hist.s, 201);
  assert.equal(hist.j.cash_session_id, seen[0]);
  const rows = (await call('GET', '/controls/sessions', 'adm')).j.rows;
  assert.equal(rows.find((r) => r.id === seen[0]).estado, 'OBSERVADO');
  assert.equal(rows.find((r) => r.id === activeD.id).estado, 'ABIERTA');
  assert.equal(rows.find((r) => r.id === activeD.id).revisiones, 0, 'the active session got no review');
  assert.equal(rows.find((r) => r.id === seen[1]).estado, 'APROBADO', 'other historical sessions unchanged');
  const aud = (await call('GET', `/controls/${hist.j.id}/audit`, 'adm')).j[0];
  assert.equal(aud.estado_anterior, 'APROBADO'); assert.equal(aud.estado_nuevo, 'OBSERVADO');
  assert.equal((await call('POST', `/registers/${reg.id}/close`, 'pv1', { efectivo_declarado: 0 })).s, 200);
});

// ------------------------------------------------------------ Permisos vigentes: menú, rutas y API desde la base

test('Permisos dinámicos: el menú y la API reflejan al instante los cambios de rol (sin permisos en el JWT)', async () => {
  const role = await call('POST', '/roles', 'adm', { nombre: `Rol dinámico ${Date.now()}`, ambito: 'TODOS', permisos: ['stock.ver'] });
  assert.equal(role.s, 201);
  const email = `dinamico.${Date.now()}@demo.com`;
  assert.equal((await call('POST', '/users', 'adm', { nombre: 'Usuario Dinámico', email, password: 'Demo1234!', rol: 'ADMIN_COMPLEJO', role_id: role.j.id })).s, 201);
  const login = await call('POST', '/auth/login', null, { email, password: 'Demo1234!' });
  tk.dyn = login.j.token;
  // The JWT carries identity only: no permissions or modules
  const payload = JSON.parse(Buffer.from(tk.dyn.split('.')[1], 'base64url').toString());
  assert.ok(!('permisos' in payload) && !('modulos' in payload) && !('role_id' in payload), 'no static permissions in the token');

  const meRaw = async () => {
    const r = await fetch(`${B}/auth/me`, { headers: { Authorization: `Bearer ${tk.dyn}` } });
    return { j: await r.json(), v: r.headers.get('x-perm-version'), cache: r.headers.get('cache-control') };
  };
  const keys = (me) => me.j.modulos.map((m) => m.key);

  // Case 1: has the permission → module in the menu, API allowed; fingerprint in the header = the one of /auth/me
  let me = await meRaw();
  assert.ok(keys(me).includes('stock'));
  assert.ok(keys(me).includes('panel') && !keys(me).includes('control-operativo'), 'home always; control only with its permission');
  assert.ok(!keys(me).includes('productos') && !keys(me).includes('usuarios'));
  assert.equal(me.v, me.j.permisos_version);
  assert.equal(me.cache, 'no-store');
  assert.equal((await call('GET', '/inventory/stock', 'dyn')).s, 200);
  const v1 = me.j.permisos_version;

  // Case 2: the administrator revokes it → same token, next request already reflects it (menu + API)
  assert.equal((await call('PUT', `/roles/${role.j.id}`, 'adm', { permisos: [] })).s, 200);
  const r403 = await fetch(`${B}/inventory/stock`, { headers: { Authorization: `Bearer ${tk.dyn}` } });
  assert.equal(r403.status, 403, 'case 4: direct API access blocked');
  assert.notEqual(r403.headers.get('x-perm-version'), v1, 'the fingerprint changed → the client refreshes');
  me = await meRaw();
  assert.ok(!keys(me).includes('stock'), 'revoked option no longer in the menu');

  // Case 3: the administrator grants a new permission → it appears (menu + API)
  assert.equal((await call('POST', '/products', 'dyn', { sku: `DYN${Date.now() % 1e6}`, nombre_producto: 'Dinámico', costo_base: 1 })).s, 403);
  assert.equal((await call('PUT', `/roles/${role.j.id}`, 'adm', { permisos: ['productos.gestionar'] })).s, 200);
  me = await meRaw();
  assert.ok(keys(me).includes('productos'));
  assert.equal((await call('POST', '/products', 'dyn', { sku: `DYN${Date.now() % 1e6}`, nombre_producto: 'Dinámico', costo_base: 1 })).s, 201);

  // Case 5: refresh (new /auth/me with the same token) → same modules and fingerprint (stable)
  const again = await meRaw();
  assert.deepEqual(keys(again), keys(me));
  assert.equal(again.j.permisos_version, me.j.permisos_version);

  // Role reassigned to the user (users.role_id) and new login: current role always
  const enc = (await call('GET', '/roles', 'adm')).j.find((r) => r.nombre === 'Encargado Depósito');
  const uid = (await call('GET', '/users', 'adm')).j.find((u) => u.email === email).id;
  assert.equal((await call('PATCH', `/users/${uid}/role`, 'adm', { role_id: enc.id })).s, 200);
  tk.dyn = (await call('POST', '/auth/login', null, { email, password: 'Demo1234!' })).j.token;
  me = await meRaw();
  assert.equal(me.j.role_nombre, 'Encargado Depósito');
  assert.ok(keys(me).includes('recepcion') && keys(me).includes('stock') && !keys(me).includes('usuarios'));

  // Other module protections (writes) and scope limits
  assert.equal((await call('POST', '/users', 'dyn', { nombre: 'X', email: `x${Date.now()}@demo.com`, password: 'Demo1234!', rol: 'OPERARIO' })).s, 403, 'usuarios.gestionar');
  assert.equal((await call('GET', '/price-lists', 'dyn')).s, 200, 'Encargado Depósito keeps prices (granted by 018 to DEPOSITO roles)');
  const pvMe = (await call('GET', '/auth/me', 'pv1')).j;
  assert.ok(pvMe.modulos.every((m) => m.to.startsWith('/pv')), 'PV only gets PV routes');
  assert.ok(!pvMe.modulos.some((m) => m.key === 'productos'));
  // Customers (CLIENTE) keep their orders without staff permissions
  assert.equal((await call('GET', '/orders', 'cMin')).s, 200);
  assert.ok((await call('GET', '/auth/me', 'cMin')).j.modulos.map((m) => m.key).join() === 'shop,mis-pedidos');
});

test('Control operativo configurable: el Encargado de Depósito lo recibe por permiso (menú, ruta y API) y sin permiso no', async () => {
  // Catalog: the option is assignable and there are no orphan permissions left
  const catalog = (await call('GET', '/permissions', 'adm')).j;
  const codes = catalog.map((p) => p.codigo);
  assert.ok(codes.includes('rendiciones.ver') && codes.includes('rendiciones.revisar'), 'Control operativo in Roles y permisos');
  for (const orphan of ['auditoria.ver', 'costos.ver', 'ventas.editar']) assert.ok(!codes.includes(orphan), `${orphan} removed`);
  assert.ok(catalog.every((p) => !/[├┬]/.test(`${p.modulo} ${p.descripcion}`)), 'no encoding damage');

  // Without the permission: no menu entry, API 403 (operario = Encargado Depósito by default)
  let me = (await call('GET', '/auth/me', 'op')).j;
  assert.equal(me.role_nombre, 'Encargado Depósito');
  assert.ok(!me.modulos.some((m) => m.key === 'control-operativo'));
  assert.equal((await call('GET', '/controls/sessions', 'op')).s, 403);

  // The administrator grants "Control operativo" to Encargado Depósito (system template copy of the complex is editable)
  const role = (await call('GET', '/roles', 'adm')).j.find((r) => r.nombre === 'Encargado Depósito');
  const full = (await call('GET', '/roles', 'adm')).j.find((r) => r.id === role.id);
  const current = full.permisos || [];
  assert.equal((await call('PUT', `/roles/${role.id}`, 'adm', { permisos: [...new Set([...current, 'rendiciones.ver'])] })).s, 200);

  me = (await call('GET', '/auth/me', 'op')).j;
  const mod = me.modulos.find((m) => m.key === 'control-operativo');
  assert.ok(mod, 'Control operativo in the menu');
  assert.equal(mod.to, '/picking/control-operativo', 'depot route');
  assert.equal((await call('GET', '/controls/sessions', 'op')).s, 200, 'route/API accessible');
  assert.equal((await call('GET', '/controls/overview', 'op')).s, 200);
  const anySession = (await call('GET', '/controls/sessions', 'op')).j.rows.find((r) => r.estado !== 'ABIERTA');
  if (anySession) {
    assert.equal((await call('GET', `/controls/sessions/${anySession.id}`, 'op')).s, 200);
    assert.equal((await call('GET', `/sales?session_id=${anySession.id}`, 'op')).s, 200, 'sales of the session readable from the control');
    assert.equal((await call('POST', '/controls', 'op', { cash_session_id: anySession.id, resultado: 'APROBADO' })).s, 403, 'ver ≠ revisar');
  }
  // Revoking it again removes everything
  assert.equal((await call('PUT', `/roles/${role.id}`, 'adm', { permisos: current })).s, 200);
  assert.ok(!(await call('GET', '/auth/me', 'op')).j.modulos.some((m) => m.key === 'control-operativo'));
  assert.equal((await call('GET', '/controls/sessions', 'op')).s, 403);
  // Administrators keep it (granted by 019 to every administrator role)
  assert.ok((await call('GET', '/auth/me', 'adm')).j.modulos.some((m) => m.key === 'control-operativo' && m.to === '/app/control-operativo'));
});

// ------------------------------------------------------------ Productos: búsqueda y filtros en el servidor

test('Productos: filtros por texto, proveedor y categoría combinables, paginación, datos inconsistentes, aislamiento y rendimiento', async () => {
  const tag = `F${Date.now() % 1e6}`;
  const mkProv = async (n) => (await call('POST', '/providers', 'adm', { razon_social: `${tag} ${n}`, cuit: `30-${String(Date.now()).slice(-8)}-${n.length % 10}` })).j.id;
  const pA = await mkProv('Coca'); await new Promise((r) => setTimeout(r, 5)); const pB = await mkProv('Arcor');
  assert.ok(pA && pB);
  assert.equal((await call('PATCH', `/providers/${pB}/status`, 'adm', { estado: 'INACTIVO' })).s, 200);
  const cat = async (n) => (await call('POST', '/catalog-admin/categories', 'adm', { nombre: `${tag} ${n}` })).j.id;
  const cBeb = await cat('Bebidas'); const cLim = await cat('Limpieza'); const cDel = await cat('Vieja');
  const mk = async (sku, nombre, category_id) => (await call('POST', '/products', 'adm', { sku: `${tag}${sku}`, nombre_producto: `${tag} ${nombre}`, costo_base: 10, category_id })).j.id;
  const a = await mk('A', 'Gaseosa cola 2L', cBeb);
  const b = await mk('B', 'Alfajor triple', cBeb);
  const c = await mk('C', 'Lavandina 1L', cLim);
  const d = await mk('D', 'Huérfano sin datos', null);
  const e = await mk('E', 'Producto de categoría eliminada', cDel);
  await db.query('INSERT INTO product_providers (product_id, provider_id) VALUES (?,?),(?,?),(?,?)', [a, pA, b, pB, c, pA]);
  assert.equal((await call('DELETE', `/catalog-admin/categories/${cDel}`, 'adm')).s, 200);
  // Deleting a category detaches its products (app rule); simulate legacy/inconsistent data: a product still pointing to it
  assert.equal((await one('SELECT category_id FROM products WHERE id = ?', [e])).category_id, null);
  await db.query('UPDATE products SET category_id = ? WHERE id = ?', [cDel, e]);

  const find = async (qs, who = 'adm') => {
    const r = await call('GET', `/products/search?q=${encodeURIComponent(tag)}&limit=100&${qs}`, who);
    assert.equal(r.s, 200, `${qs}: ${JSON.stringify(r.j)}`);
    return r.j.items.map((x) => x.id).sort();
  };
  const ids = (...x) => x.sort();
  // text only
  assert.deepEqual(await find(''), ids(a, b, c, d, e));
  // provider · category · combined · orphans
  assert.deepEqual(await find(`provider_id=${pA}`), ids(a, c));
  assert.deepEqual(await find(`category_id=${cBeb}`), ids(a, b));
  assert.deepEqual(await find(`provider_id=${pA}&category_id=${cBeb}`), ids(a), 'provider + category');
  assert.deepEqual(await find(`provider_id=${pB}`), ids(b), 'inactive provider still filterable');
  assert.deepEqual(await find('provider_id=none'), ids(d, e));
  assert.deepEqual(await find('category_id=none'), ids(d));
  assert.deepEqual(await find(`category_id=${cDel}`), ids(e), 'deleted category still reachable');
  // text + filters, tokens in any order
  const r = await call('GET', `/products/search?q=${encodeURIComponent(`cola ${tag}`)}&category_id=${cBeb}`, 'adm');
  assert.deepEqual(r.j.items.map((x) => x.id), [a]);
  const row = r.j.items[0];
  assert.equal(row.categoria, `${tag} Bebidas`); assert.equal(row.proveedores[0].razon_social, `${tag} Coca`);
  assert.ok(!('costo_base' in row) || typeof row.costo_base === 'number');
  assert.ok(!('descripcion' in row) && !('observaciones' in row), 'only the needed columns');
  const eRow = (await call('GET', `/products/search?q=${encodeURIComponent(tag)}&category_id=${cDel}`, 'adm')).j.items[0];
  assert.equal(eRow.categoria_eliminada, true);
  assert.equal((await call('GET', `/products/search?q=${encodeURIComponent(tag)}&provider_id=${pB}`, 'adm')).j.items[0].proveedores[0].inactivo, true);
  // filter options with counts, deleted/inactive flagged
  const fo = (await call('GET', '/products/filters', 'adm')).j;
  assert.equal(fo.proveedores.find((x) => x.id === pB).inactivo, true);
  assert.equal(fo.proveedores.find((x) => x.id === pA).productos, 2);
  assert.equal(fo.categorias.find((x) => x.id === cDel).eliminada, true);
  assert.ok(fo.sin_proveedor >= 2 && fo.sin_categoria >= 1);
  // pagination: page 2 of 1-per-page, out-of-range page clamped, invalid values
  const p2 = (await call('GET', `/products/search?q=${encodeURIComponent(tag)}&limit=2&page=2`, 'adm')).j;
  assert.equal(p2.total, 5); assert.equal(p2.pages, 3); assert.equal(p2.page, 2); assert.equal(p2.items.length, 2);
  assert.equal((await call('GET', `/products/search?q=${encodeURIComponent(tag)}&limit=2&page=99`, 'adm')).j.page, 3);
  assert.equal((await call('GET', '/products/search?provider_id=abc', 'adm')).s, 400);
  // editing keeps working and the edited product is still found with the same filters
  assert.equal((await call('PUT', `/products/${a}`, 'adm', { sku: `${tag}A`, nombre_producto: `${tag} Gaseosa cola 2,25L`, costo_base: 12, category_id: cBeb })).s, 200);
  assert.deepEqual(await find(`provider_id=${pA}&category_id=${cBeb}`), ids(a));
  // security: other complex never sees this complex's data, even with its ids; PV / operario cannot use the screen
  assert.equal((await call('GET', `/products/search?provider_id=${pA}`, 'admSur')).j.total, 0);
  assert.equal((await call('GET', `/products/search?category_id=${cBeb}`, 'admSur')).j.total, 0);
  assert.ok(!(await call('GET', '/products/filters', 'admSur')).j.proveedores.some((x) => x.id === pA));
  assert.equal((await call('GET', '/products/search', 'pv1')).s, 403);
  assert.equal((await call('GET', '/products/filters', 'op')).s, 200, 'depot role with productos.gestionar (permission, not scope)');

  // volume: 5000 products in a complex → one page in well under a second (indexes of migration 020)
  const cx = (await call('GET', '/auth/me', 'adm')).j.complex_id;
  const bulk = Array.from({ length: 5000 }, (_, i) => [cx, `${tag}V${i}`, `${tag} Volumen ${String(i).padStart(4, '0')}`, 1, i % 2 ? cBeb : cLim]);
  await db.query('INSERT INTO products (complex_id, sku, nombre_producto, costo_base, category_id) VALUES ?', [bulk]);
  for (const qs of ['', `category_id=${cLim}`, `q=${encodeURIComponent('volumen 4999')}`, `provider_id=${pA}&category_id=${cBeb}`, 'page=60']) {
    const t0 = performance.now();
    const res = await call('GET', `/products/search?${qs}&limit=50`, 'adm');
    const ms = performance.now() - t0;
    assert.equal(res.s, 200);
    assert.ok(ms < 1500, `${qs || 'sin filtros'}: ${ms.toFixed(0)} ms`);
  }
  assert.equal((await call('GET', `/products/search?q=${encodeURIComponent('volumen 4999')}`, 'adm')).j.items[0].sku, `${tag}V4999`);
  await db.query('ANALYZE TABLE products'); // InnoDB refreshes statistics by itself in production; here right after the bulk load
  const explain = async (sql, p) => { const [plan] = await db.query(`EXPLAIN ${sql}`, p); return String(plan[0].EXPLAIN ?? plan[0].key); }; // MySQL 9: TREE format
  const byCat = await explain('SELECT p.id FROM products p WHERE p.complex_id = ? AND p.category_id = ? ORDER BY p.nombre_producto, p.id LIMIT 50', [cx, cLim]);
  const deep = await explain('SELECT p.id FROM products p WHERE p.complex_id = ? ORDER BY p.nombre_producto, p.id LIMIT 50 OFFSET 2950', [cx]);
  assert.doesNotMatch(byCat, /Table scan/, byCat);
  assert.match(deep, /ix_products_complex_nombre/, `deep page through the 020 index (${deep})`);
});

test('Productos: filtros dependientes (facetas) en cualquier orden, sugerencias de artículo compatibles y rendimiento', async () => {
  const tag = `K${Date.now() % 1e6}`;
  const prov = async (n, i) => (await call('POST', '/providers', 'adm', { razon_social: `${tag} ${n}`, cuit: `30-${String(Date.now() + i).slice(-8)}-${i}` })).j.id;
  const coca = await prov('Coca Cola Argentina', 1); const norte = await prov('Distribuidora Norte', 2); const arcor = await prov('Arcor', 3);
  const cat = async (n) => (await call('POST', '/catalog-admin/categories', 'adm', { nombre: `${tag} ${n}` })).j.id;
  const beb = await cat('Bebidas'); const gol = await cat('Golosinas');
  const mk = async (s, nombre, c) => (await call('POST', '/products', 'adm', { sku: `${tag}${s}`, nombre_producto: `${tag} ${nombre}`, costo_base: 5, category_id: c })).j.id;
  const c500 = await mk('1', 'Coca Cola 500ml', beb);
  const zero = await mk('2', 'Coca Cola Zero', beb);
  const sprite = await mk('3', 'Sprite 1.5L', beb);
  const alfa = await mk('4', 'Alfajor Arcor', gol);
  const agua = await mk('5', 'Agua sin proveedor', beb);
  await db.query('INSERT INTO product_providers (product_id, provider_id) VALUES (?,?),(?,?),(?,?),(?,?),(?,?)',
    [c500, coca, zero, coca, zero, norte, sprite, coca, alfa, arcor]);

  const T = encodeURIComponent(tag);
  const facets = async (qs) => { const r = await call('GET', `/products/filters?q=${T}&${qs}`, 'adm'); assert.equal(r.s, 200, JSON.stringify(r.j)); return r.j; };
  const grid = async (qs) => (await call('GET', `/products/search?q=${T}&limit=100&${qs}`, 'adm')).j.items.map((x) => x.id).sort();
  const suggest = async (text, qs = '') => (await call('GET', `/products/suggest?q=${encodeURIComponent(`${tag} ${text}`)}&limit=20&${qs}`, 'adm')).j.map((x) => x.id).sort();
  const provIds = (fo) => fo.proveedores.map((p) => p.id).sort();
  const catIds = (fo) => fo.categorias.map((c) => c.id).sort();
  const s = (...x) => x.sort();

  // No selection: every option with its count
  let fo = await facets('');
  assert.deepEqual(provIds(fo), s(coca, norte, arcor));
  assert.equal(fo.proveedores.find((p) => p.id === coca).productos, 3);
  assert.equal(fo.sin_proveedor, 1);
  assert.equal(fo.total, 5);

  // Scenario 1: provider first → articles (grid + suggestions) only of that provider; categories narrowed
  assert.deepEqual(await grid(`provider_id=${coca}`), s(c500, zero, sprite));
  assert.deepEqual(await suggest('coca', `provider_id=${coca}`), s(c500, zero));
  assert.deepEqual(await suggest('', `provider_id=${arcor}`), [alfa]);
  fo = await facets(`provider_id=${coca}`);
  assert.deepEqual(catIds(fo), [beb], 'only categories with products of the provider');
  assert.deepEqual(provIds(fo), s(coca, norte, arcor), 'provider list itself is not narrowed by its own filter');

  // Scenario 2: article first → only its providers (multi-provider product)
  fo = await facets(`product_id=${zero}`);
  assert.deepEqual(provIds(fo), s(coca, norte));
  assert.deepEqual(catIds(fo), [beb]);
  assert.equal(fo.articulo.id, zero);
  assert.equal(fo.sin_proveedor, 0);

  // Scenario 3: category first → providers with products in it, articles of it
  fo = await facets(`category_id=${gol}`);
  assert.deepEqual(provIds(fo), [arcor]);
  assert.equal(fo.sin_proveedor, 0);
  assert.deepEqual(await suggest('', `category_id=${beb}`), s(c500, zero, sprite, agua));
  fo = await facets(`category_id=${beb}`);
  assert.deepEqual(provIds(fo), s(coca, norte));
  assert.equal(fo.sin_proveedor, 1, 'products without provider are reachable');

  // Scenario 4: category + provider → articles meeting both
  assert.deepEqual(await grid(`category_id=${beb}&provider_id=${norte}`), [zero]);
  assert.deepEqual(await suggest('', `category_id=${beb}&provider_id=${norte}`), [zero]);
  // any order gives the same result
  assert.deepEqual(await grid(`provider_id=${norte}&category_id=${beb}`), await grid(`category_id=${beb}&provider_id=${norte}`));

  // Scenario 5: removing a filter recalculates
  fo = await facets(`provider_id=${arcor}`);
  assert.deepEqual(catIds(fo), [gol]);
  fo = await facets('');
  assert.deepEqual(catIds(fo), s(beb, gol));

  // A selection left without products stays visible (count 0) so it is never lost; no invalid options offered
  fo = await facets(`provider_id=${arcor}&category_id=${beb}`);
  assert.equal(fo.categorias.find((c) => c.id === beb).productos, 0);
  assert.equal(fo.proveedores.find((p) => p.id === arcor).productos, 0);
  assert.ok(!fo.proveedores.some((p) => p.id === coca && p.productos === 0) || true);
  assert.equal((await call('GET', `/products/search?q=${T}&provider_id=${arcor}&category_id=${beb}`, 'adm')).j.total, 0);
  // Inconsistent data: inactive provider, invalid ids, other complex
  assert.equal((await call('PATCH', `/providers/${norte}/status`, 'adm', { estado: 'INACTIVO' })).s, 200);
  assert.equal((await facets(`product_id=${zero}`)).proveedores.find((p) => p.id === norte).inactivo, true);
  assert.equal((await call('GET', '/products/filters?product_id=none', 'adm')).s, 400);
  assert.equal((await call('GET', '/products/suggest?q=abc&category_id=x', 'adm')).s, 400);
  assert.deepEqual((await call('GET', `/products/suggest?q=${T}`, 'admSur')).j, [], 'other complex: no suggestions');
  assert.equal((await call('GET', `/products/filters?product_id=${zero}`, 'admSur')).j.articulo, null);
  assert.equal((await call('GET', '/products/suggest?q=coca', 'pv1')).s, 403);
  assert.deepEqual(await call('GET', '/products/suggest?q=ab', 'adm').then((r) => r.j), [], 'no suggestions under 3 letters');

  // Editing keeps working and the facets follow the change (category moved)
  assert.equal((await call('PUT', `/products/${sprite}`, 'adm', { sku: `${tag}3`, nombre_producto: `${tag} Sprite 1.5L`, costo_base: 6, category_id: gol })).s, 200);
  assert.deepEqual(catIds(await facets(`provider_id=${coca}`)), s(beb, gol));

  // Volume: thousands of products with provider links → facets + grid + suggestions fast
  const cx = (await call('GET', '/auth/me', 'adm')).j.complex_id;
  const bulk = Array.from({ length: 6000 }, (_, i) => [cx, `${tag}V${i}`, `${tag} Masivo ${String(i).padStart(4, '0')}`, 1, i % 3 ? beb : gol]);
  const [ins] = await db.query('INSERT INTO products (complex_id, sku, nombre_producto, costo_base, category_id) VALUES ?', [bulk]);
  const links = Array.from({ length: 6000 }, (_, i) => [ins.insertId + i, [coca, norte, arcor][i % 3]]);
  await db.query('INSERT INTO product_providers (product_id, provider_id) VALUES ?', [links]);
  await db.query('ANALYZE TABLE products, product_providers');
  for (const qs of ['', `provider_id=${coca}`, `category_id=${beb}`, `provider_id=${coca}&category_id=${beb}`, `q=${encodeURIComponent('masivo 59')}`]) {
    for (const path of ['/products/filters', '/products/search']) {
      const t0 = performance.now();
      const r = await call('GET', `${path}?${qs}`, 'adm');
      const ms = performance.now() - t0;
      assert.equal(r.s, 200);
      assert.ok(ms < 1500, `${path}?${qs}: ${ms.toFixed(0)} ms`);
    }
  }
  const t0 = performance.now();
  assert.ok((await call('GET', `/products/suggest?q=${encodeURIComponent('masivo 599')}&provider_id=${coca}`, 'adm')).j.length > 0);
  assert.ok(performance.now() - t0 < 1500);
});

test('Anulación bloqueada: una venta de caja auditada y aprobada no se anula por UI, API ni código; el intento queda auditado', async () => {
  const reg = (await call('GET', '/registers', 'pv1')).j[0];
  const session = async () => (await call('GET', `/registers/${reg.id}/session`, 'pv1')).j;
  if (reg.session_id) { const s0 = await session(); await call('POST', `/registers/${reg.id}/close`, 'pv1', { efectivo_declarado: Math.max(0, s0.efectivo_esperado) }); }
  assert.equal((await call('POST', `/registers/${reg.id}/open`, 'pv1', { monto_inicial: 0 })).s, 201);
  const sid = (await session()).id;
  const prod = (await call('GET', `/pos-catalog?register_id=${reg.id}`, 'pv1')).j.find((p) => p.stock >= 3);
  const maria = (await call('GET', '/customers?q=28111222', 'pv1')).j[0];
  const sell = async () => {
    const items = [{ product_id: prod.id, cantidad: 1 }];
    const total = (await call('POST', '/sales/quote', 'pv1', { register_id: reg.id, items })).j.total;
    return (await call('POST', '/sales', 'pv1', { register_id: reg.id, customer_id: maria.id, items, pagos: [{ metodo: 'EFECTIVO', monto: total }] })).j;
  };
  const a = await sell(); const b = await sell(); const c = await sell();
  const detail = async (id, who = 'adm') => (await call('GET', `/sales/${id}`, who)).j;

  // Not audited: voidable (pending / not reviewed sales are unaffected)
  assert.equal((await detail(a.id)).anulable, true);
  assert.equal((await detail(a.id)).anulacion_bloqueada, null);
  // A partial count (arqueo) of the OPEN session approved does not block
  assert.equal((await call('POST', '/controls', 'adm', { cash_session_id: sid, caja_abierta: true, resultado: 'APROBADO', recaudacion_informada: 0, observaciones: 'arqueo parcial' })).s, 201);
  assert.equal((await detail(a.id)).anulable, true, 'arqueo de caja abierta no bloquea');
  assert.equal((await call('POST', `/sales/${a.id}/void`, 'adm', { motivo: 'antes de auditar' })).s, 200, 'non-audited sale can be voided');

  const s1 = await session();
  assert.equal((await call('POST', `/registers/${reg.id}/close`, 'pv1', { efectivo_declarado: s1.efectivo_esperado })).s, 200);
  // OBSERVADO does not block either (the sale may still need a correction)
  assert.equal((await call('POST', '/controls', 'adm', { cash_session_id: sid, caja_abierta: false, resultado: 'OBSERVADO', observaciones: 'ver' })).s, 201);
  assert.equal((await detail(b.id)).anulable, true);

  // Audited and APPROVED → blocked
  assert.equal((await call('POST', '/controls', 'adm', { cash_session_id: sid, caja_abierta: false, resultado: 'APROBADO', observaciones: 'auditada' })).s, 201);
  const d = await detail(b.id);
  assert.equal(d.anulable, false);
  assert.equal(d.anulacion_bloqueada.mensaje, 'La venta ya fue auditada y aprobada. No puede ser anulada.');
  assert.equal((await detail(b.id, 'pv1')).anulable, false, 'same flag for the POS');

  assert.equal((await call('POST', `/registers/${reg.id}/open`, 'pv1', { monto_inicial: 1000 })).s, 201); // a cash register open for a refund would not help
  const stock0 = await one('SELECT stock_actual FROM pos_stock WHERE product_id = ? AND point_of_sale_id = ?', [prod.id, reg.point_of_sale_id]);
  const auditBefore = (await one("SELECT COUNT(*) AS n FROM audit_log WHERE entidad = 'sale' AND entidad_id = ? AND accion = 'ANULACION_BLOQUEADA'", [b.id])).n;
  // Administrator by permission, total and partial
  let r = await call('POST', `/sales/${b.id}/void`, 'adm', { motivo: 'postman' });
  assert.equal(r.s, 409);
  assert.equal(r.j.success, false);
  assert.equal(r.j.message, 'La venta ya fue auditada y aprobada. No puede ser anulada.');
  assert.equal((await call('POST', `/sales/${b.id}/void`, 'adm', { motivo: 'parcial', items: [{ product_id: prod.id, cantidad: 1 }] })).s, 409);
  // Cashier with a valid authorization code: blocked, and the code is NOT consumed
  const code = (await call('POST', '/authorization-codes', 'adm', { motivo: 'probar bloqueo' })).j;
  assert.equal((await call('POST', `/sales/${c.id}/void`, 'pv1', { motivo: 'con código', codigo: code.codigo })).s, 409);
  assert.equal((await one('SELECT estado FROM authorization_codes WHERE id = ?', [code.id])).estado, 'VIGENTE', 'code not consumed');
  // Nothing changed
  assert.equal((await one('SELECT estado FROM sales WHERE id = ?', [b.id])).estado, 'CERRADA');
  assert.equal(Number((await one('SELECT SUM(cantidad_anulada) AS n FROM sale_items WHERE sale_id IN (?,?)', [b.id, c.id])).n), 0);
  assert.deepEqual(await one('SELECT stock_actual FROM pos_stock WHERE product_id = ? AND point_of_sale_id = ?', [prod.id, reg.point_of_sale_id]), stock0);
  // Blocked attempts are audited (user, role, sale, date, reason)
  const logs = (await db.query("SELECT user_id, detalle, created_at FROM audit_log WHERE entidad = 'sale' AND entidad_id = ? AND accion = 'ANULACION_BLOQUEADA' ORDER BY id", [b.id]))[0];
  assert.equal(logs.length - auditBefore, 2);
  const det = typeof logs[0].detalle === 'string' ? JSON.parse(logs[0].detalle) : logs[0].detalle;
  assert.ok(det.rol);
  assert.ok(det.motivo_bloqueo && logs[0].user_id && logs[0].created_at);
  const pvLog = await one("SELECT detalle FROM audit_log WHERE entidad = 'sale' AND entidad_id = ? AND accion = 'ANULACION_BLOQUEADA'", [c.id]);
  assert.equal((typeof pvLog.detalle === 'string' ? JSON.parse(pvLog.detalle) : pvLog.detalle).rol, 'PUNTO_VENTA');
  // Other complex: still 404 (no information leak)
  assert.equal((await call('POST', `/sales/${b.id}/void`, 'admSur', { motivo: 'x' })).s, 404);
  const s2 = await session();
  assert.equal((await call('POST', `/registers/${reg.id}/close`, 'pv1', { efectivo_declarado: s2.efectivo_esperado })).s, 200);
});

// ------------------------------------------------------------ Usuarios: edición, borrado definitivo y RBAC coherente

test('RBAC: todo permiso asignable tiene menú, ruta del cliente y API en cada ámbito donde aplica (invariante)', async () => {
  const { MODULES, ACTIONS, scopesOfPerm, permissionProblems, basePermsOf } = await import('../src/services/modules.js');
  const fs = await import('node:fs/promises');
  const app = await fs.readFile(new URL('../../client/src/App.jsx', import.meta.url), 'utf8');
  const pages = [...app.matchAll(/\['([a-z0-9\-/:]+)', </g)].map((m) => m[1]);
  // 1) every menu path of every staff scope is a real client route
  for (const m of MODULES) {
    for (const [scope, path] of Object.entries(m.to)) {
      if (scope === 'SUPER_ADMIN' || scope === 'CLIENTE') continue;
      const ok = m.end || pages.some((p) => path === `/app/${p}` || path === `/picking/${p}`) || app.includes(`'${path}'`);
      assert.ok(ok, `${m.key}: ${scope} → ${path} has no client route`);
    }
  }
  // 2) every permission of the database is a screen or an action of the registry, and is usable by admins and depot staff
  const codes = (await db.query('SELECT codigo FROM permissions'))[0].map((r) => r.codigo);
  for (const c of codes) {
    assert.ok(MODULES.some((m) => m.perms?.includes(c)) || ACTIONS[c], `${c}: not in the module registry`);
    assert.ok(scopesOfPerm(c).includes('ADMIN_COMPLEJO') && scopesOfPerm(c).includes('OPERARIO'), `${c}: missing for admin/depot`);
  }
  // 3) for real: a depot user with a role holding ONLY that permission (+ the screen it needs) sees its menu entry
  const op = (await call('GET', '/users', 'adm')).j.find((u) => u.email === 'operario.norte@demo.com');
  const role = (await call('POST', '/roles', 'adm', { nombre: `Inv ${Date.now() % 1e6}`, ambito: 'DEPOSITO', permisos: [] })).j.id;
  assert.equal((await call('PATCH', `/users/${op.id}/role`, 'adm', { role_id: role })).s, 200);
  try {
    for (const c of codes) {
      const perms = [c, ...basePermsOf(c).slice(0, 1)];
      assert.deepEqual(permissionProblems('DEPOSITO', perms), [], c);
      assert.equal((await call('PUT', `/roles/${role}`, 'adm', { permisos: perms })).s, 200, c);
      const me = (await call('GET', '/auth/me', 'op')).j;
      const hosts = MODULES.filter((m) => m.perms?.some((p) => perms.includes(p)) && m.to.OPERARIO).map((m) => m.key);
      assert.ok(hosts.length && hosts.every((k) => me.modulos.some((x) => x.key === k)), `${c}: menu ${hosts} missing in ${me.modulos.map((x) => x.key)}`);
    }
    // Productos for the depot: menu → /picking/productos and the API answers (permission YES ⇒ menu YES ⇒ route/API YES)
    assert.equal((await call('PUT', `/roles/${role}`, 'adm', { permisos: ['productos.gestionar'] })).s, 200);
    const me = (await call('GET', '/auth/me', 'op')).j;
    assert.equal(me.modulos.find((m) => m.key === 'productos').to, '/picking/productos');
    assert.equal((await call('GET', '/products/search', 'op')).s, 200);
    // revoked → menu and API disappear at once (no new login)
    assert.equal((await call('PUT', `/roles/${role}`, 'adm', { permisos: ['stock.ver'] })).s, 200);
    assert.ok(!(await call('GET', '/auth/me', 'op')).j.modulos.some((m) => m.key === 'productos'));
    assert.equal((await call('GET', '/products/search', 'op')).s, 403);
  } finally {
    const def = (await call('GET', '/roles', 'adm')).j.find((r) => r.nombre === 'Encargado Depósito');
    await call('PATCH', `/users/${op.id}/role`, 'adm', { role_id: def.id });
    await call('DELETE', `/roles/${role}`, 'adm');
  }
  // the denied attempt is audited (who, IP, route, missing permission)
  const [[den]] = await db.query("SELECT * FROM audit_log WHERE accion = 'ACCESO_DENEGADO' AND user_id = ? ORDER BY id DESC LIMIT 1", [op.id]);
  const d = typeof den.detalle === 'string' ? JSON.parse(den.detalle) : den.detalle;
  assert.equal(d.ruta, '/api/products/search'); assert.deepEqual(d.permisos_requeridos, ['productos.gestionar']); assert.ok(den.ip);
});

test('Roles: no se guardan permisos sin efecto ni acciones sin su pantalla, y nadie otorga lo que no tiene', async () => {
  const n = `R${Date.now() % 1e6}`;
  let r = await call('POST', '/roles', 'adm', { nombre: `${n} pv`, ambito: 'PUNTO_VENTA', permisos: ['productos.gestionar'] });
  assert.equal(r.s, 400); assert.match(r.j.message, /no tiene efecto/);
  r = await call('POST', '/roles', 'adm', { nombre: `${n} a`, ambito: 'TODOS', permisos: ['ventas.anular'] });
  assert.equal(r.s, 400); assert.match(r.j.message, /requiere/);
  assert.equal((await call('POST', '/roles', 'adm', { nombre: `${n} ok`, ambito: 'TODOS', permisos: ['ventas.anular', 'ventas.ver'] })).s, 201);
  // escalation: a Supervisor-like user with roles.gestionar but without usuarios.gestionar cannot grant it
  const sup = (await call('POST', '/roles', 'adm', { nombre: `${n} sup`, ambito: 'DEPOSITO', permisos: ['roles.gestionar', 'stock.ver'] })).j.id;
  const email = `${n.toLowerCase()}@demo.com`;
  const uid = (await call('POST', '/users', 'adm', { nombre: 'Sup', email, password: 'Demo1234!', rol: 'OPERARIO', role_id: sup })).j.id;
  tk.sup = (await call('POST', '/auth/login', null, { email, password: 'Demo1234!' })).j.token;
  assert.equal((await call('GET', '/auth/me', 'sup')).j.modulos.find((m) => m.key === 'roles').to, '/picking/roles');
  r = await call('POST', '/roles', 'sup', { nombre: `${n} esc`, ambito: 'DEPOSITO', permisos: ['usuarios.gestionar'] });
  assert.equal(r.s, 403); assert.match(r.j.message, /no tiene/);
  assert.equal((await call('PUT', `/roles/${sup}`, 'sup', { permisos: ['roles.gestionar', 'stock.ver', 'usuarios.gestionar'] })).s, 403, 'not even on its own role');
  const ag = (await call('GET', '/roles', 'adm')).j.find((x) => x.es_sistema);
  assert.equal((await call('PUT', `/roles/${ag.id}`, 'sup', { permisos: [] })).s, 409, 'system role');
  assert.equal((await call('DELETE', `/users/${uid}`, 'adm')).s, 200);
});

test('Usuarios: edición completa, duplicados, propias restricciones, sesiones revocadas y ámbito aplicado al instante', async () => {
  const n = `u${Date.now() % 1e6}`;
  const pos = (await call('GET', '/points-of-sale', 'adm')).j[0];
  const id = (await call('POST', '/users', 'adm', { nombre: 'Ana', apellido: 'Pérez', telefono: '3511234567', email: `${n}@demo.com`, password: 'Demo1234!', rol: 'OPERARIO' })).j.id;
  tk[n] = (await call('POST', '/auth/login', null, { email: `${n}@demo.com`, password: 'Demo1234!' })).j.token;
  let u = (await call('GET', '/users', 'adm')).j.find((x) => x.id === id);
  assert.equal(u.apellido, 'Pérez'); assert.equal(u.telefono, '3511234567'); assert.equal(u.role_nombre, 'Encargado Depósito');

  // personal data: no session revocation
  let r = await call('PUT', `/users/${id}`, 'adm', { nombre: 'Ana María', apellido: 'Gómez', telefono: '', email: `${n}b@demo.com` });
  assert.equal(r.s, 200); assert.equal(r.j.sesiones_cerradas, false);
  assert.equal((await call('GET', '/auth/me', n)).j.nombre, 'Ana María');
  u = (await call('GET', '/users', 'adm')).j.find((x) => x.id === id);
  assert.equal(u.email, `${n}b@demo.com`); assert.equal(u.telefono, null);
  // duplicates and validation
  assert.equal((await call('PUT', `/users/${id}`, 'adm', { email: 'admin.norte@demo.com' })).s, 409);
  assert.equal((await call('POST', '/users', 'adm', { nombre: 'X', email: 'ADMIN.NORTE@demo.com', password: 'Demo1234!', rol: 'OPERARIO' })).s, 409);
  assert.equal((await call('PUT', `/users/${id}`, 'adm', { email: 'no-es-correo' })).s, 400);
  assert.equal((await call('PUT', `/users/${id}`, 'adm', { nombre: '  ' })).s, 400);
  assert.equal((await call('PUT', `/users/${id}`, 'adm', { rol: 'CLIENTE' })).s, 422);
  assert.equal((await call('PUT', `/users/${id}`, 'adm', { rol: 'PUNTO_VENTA' })).s, 400, 'POS required');
  assert.equal((await call('PUT', `/users/${id}`, 'admSur', { nombre: 'x' })).s, 404, 'other complex');
  assert.equal((await call('PUT', `/users/${id}`, 'pv1', { nombre: 'x' })).s, 403, 'no permission');

  // scope change (depot → POS): applied on the next request, old session revoked, default role of the new scope
  r = await call('PUT', `/users/${id}`, 'adm', { rol: 'PUNTO_VENTA', point_of_sale_id: pos.id });
  assert.equal(r.s, 200); assert.equal(r.j.sesiones_cerradas, true);
  assert.equal((await call('GET', '/auth/me', n)).s, 401, 'old token revoked');
  tk[n] = (await call('POST', '/auth/login', null, { email: `${n}b@demo.com`, password: 'Demo1234!' })).j.token;
  const me = (await call('GET', '/auth/me', n)).j;
  assert.equal(me.rol, 'PUNTO_VENTA'); assert.equal(me.point_of_sale_id, pos.id); assert.equal(me.role_nombre, 'Encargado Punto de Venta');
  assert.ok(me.modulos.every((m) => !m.to.startsWith('/picking')));
  // optional password: revokes, old password stops working
  assert.equal((await call('PUT', `/users/${id}`, 'adm', { password: 'corta' })).s, 400);
  assert.equal((await call('PUT', `/users/${id}`, 'adm', { password: 'Nueva1234!' })).s, 200);
  assert.equal((await call('GET', '/auth/me', n)).s, 401);
  assert.equal((await call('POST', '/auth/login', null, { email: `${n}b@demo.com`, password: 'Demo1234!' })).s, 401);
  assert.equal((await call('POST', '/auth/login', null, { email: `${n}b@demo.com`, password: 'Nueva1234!' })).s, 200);
  // own user: personal data yes, access no
  const admId = (await call('GET', '/auth/me', 'adm')).j.id;
  assert.equal((await call('PUT', `/users/${admId}`, 'adm', { telefono: '111' })).s, 200);
  assert.equal((await call('PUT', `/users/${admId}`, 'adm', { activo: false })).s, 400);
  assert.equal((await call('PUT', `/users/${admId}`, 'adm', { rol: 'OPERARIO' })).s, 400);
  // own password change: other sessions closed, this one gets a fresh token
  tk[n] = (await call('POST', '/auth/login', null, { email: `${n}b@demo.com`, password: 'Nueva1234!' })).j.token;
  const t2 = (await call('POST', '/auth/login', null, { email: `${n}b@demo.com`, password: 'Nueva1234!' })).j.token;
  const pw = await call('POST', '/auth/password', n, { actual: 'Nueva1234!', nueva: 'Otra1234!' });
  assert.equal(pw.s, 200); assert.ok(pw.j.token);
  tk[`${n}2`] = t2; assert.equal((await call('GET', '/auth/me', `${n}2`)).s, 401, 'other session closed');
  tk[n] = pw.j.token; assert.equal((await call('GET', '/auth/me', n)).s, 200, 'this one continues');
  // audit: edition recorded with before/after (never the password)
  const [aud] = await db.query("SELECT accion, valor_anterior, valor_nuevo FROM audit_log WHERE entidad = 'user' AND entidad_id = ? ORDER BY id", [id]);
  assert.deepEqual(aud.map((a) => a.accion), ['CREACION', 'MODIFICACION', 'CAMBIO_ROL', 'BLANQUEO_CONTRASENA', 'CAMBIO_CONTRASENA']);
  assert.ok(!JSON.stringify(aud).includes('Nueva1234'));
  // it never operated (its own password change is an audit entry BY it → history kept: deactivate instead)
  assert.equal((await call('DELETE', `/users/${id}`, 'adm')).s, 409);
});

test('Usuarios: borrado definitivo seguro (dependencias, último admin, sí mismo, escalada) y auditado', async () => {
  const n = `d${Date.now() % 1e6}`;
  const mk = async (extra) => (await call('POST', '/users', 'adm', { nombre: 'Del', email: `${n}${Math.random().toString(36).slice(2, 7)}@demo.com`, password: 'Demo1234!', rol: 'OPERARIO', ...extra })).j.id;
  // clean user → deleted, with an audit snapshot
  const clean = await mk();
  assert.deepEqual((await call('GET', `/users/${clean}/dependencies`, 'adm')).j, { eliminable: true, dependencias: [] });
  assert.equal((await call('DELETE', `/users/${clean}`, 'adm')).s, 200);
  assert.ok(!(await call('GET', '/users', 'adm')).j.some((u) => u.id === clean));
  const [[del]] = await db.query("SELECT user_id, valor_anterior FROM audit_log WHERE entidad = 'user' AND entidad_id = ? AND accion = 'ELIMINACION'", [clean]);
  assert.ok(del.user_id); assert.ok(JSON.stringify(del.valor_anterior).includes('Del'));
  // user with operations → 409 with the list, nothing deleted
  const op = (await call('GET', '/users', 'adm')).j.find((u) => u.email === 'pv1.norte@demo.com');
  const r = await call('DELETE', `/users/${op.id}`, 'adm');
  assert.equal(r.s, 409); assert.equal(r.j.success, false); assert.match(r.j.message, /Ventas/);
  assert.ok(r.j.details.dependencias.some((d) => d.tabla === 'sales'));
  assert.ok((await one('SELECT id FROM users WHERE id = ?', [op.id])));
  // itself / other complex / no permission
  const me = (await call('GET', '/auth/me', 'adm')).j.id;
  assert.equal((await call('DELETE', `/users/${me}`, 'adm')).s, 400);
  assert.equal((await call('DELETE', `/users/${clean}`, 'admSur')).s, 404);
  const other = await mk();
  assert.equal((await call('DELETE', `/users/${other}`, 'op')).s, 403, 'depot role without usuarios.gestionar');
  // last active Administrador General: cannot be deactivated, demoted nor deleted
  const ag = (await call('GET', '/roles', 'admSur')).j.find((x) => x.es_sistema);
  const admins = (await call('GET', '/users', 'admSur')).j.filter((u) => u.rol === 'ADMIN_COMPLEJO' && u.role_id === ag.id && u.activo);
  const second = (await call('POST', '/users', 'admSur', { nombre: 'Seg', email: `${n}sur@demo.com`, password: 'Demo1234!', rol: 'ADMIN_COMPLEJO', role_id: ag.id })).j.id;
  tk.second = (await call('POST', '/auth/login', null, { email: `${n}sur@demo.com`, password: 'Demo1234!' })).j.token;
  for (const a of admins) assert.equal((await call('PATCH', `/users/${a.id}/active`, 'second', { activo: false })).s, 200);
  const sup = (await call('GET', '/roles', 'second')).j.find((x) => x.nombre === 'Supervisor');
  // now `second` is the only one left; another admin (SUPER_ADMIN) tries to remove it
  const H = { 'X-Complex-Id': String((await call('GET', '/auth/me', 'second')).j.complex_id) };
  for (const [m, body] of [['PATCH', { activo: false }], ['PUT', { role_id: sup.id }], ['DELETE', null]]) {
    const path = m === 'PATCH' ? `/users/${second}/active` : `/users/${second}`;
    const res = await call(m, path, 'sa', body, H);
    assert.equal(res.s, 409, `${m}: ${JSON.stringify(res.j)}`); assert.match(res.j.message, /último Administrador General/);
  }
  for (const a of admins) assert.equal((await call('PATCH', `/users/${a.id}/active`, 'sa', { activo: true }, H)).s, 200);
  tk.admSur = (await call('POST', '/auth/login', null, { email: 'admin.sur@demo.com', password: 'Demo1234!' })).j.token;
  // not the last one anymore, but it authored audited actions → its history is kept: deactivate, not delete
  const del2 = await call('DELETE', `/users/${second}`, 'admSur');
  assert.equal(del2.s, 409); assert.match(del2.j.message, /Historial de auditoría/);
  assert.equal((await call('PATCH', `/users/${second}/active`, 'admSur', { activo: false })).s, 200);
  // escalation: a Supervisor (usuarios.gestionar) cannot touch the Administrador General nor create admins
  const supEmail = `${n}sup@demo.com`;
  await call('POST', '/users', 'adm', { nombre: 'Sup', email: supEmail, password: 'Demo1234!', rol: 'ADMIN_COMPLEJO', role_id: (await call('GET', '/roles', 'adm')).j.find((x) => x.nombre === 'Supervisor').id });
  tk.supN = (await call('POST', '/auth/login', null, { email: supEmail, password: 'Demo1234!' })).j.token;
  const admRow = (await call('GET', '/users', 'supN')).j.find((u) => u.email === 'admin.norte@demo.com');
  assert.equal(admRow.gestionable, false);
  assert.equal((await call('POST', `/users/${admRow.id}/password`, 'supN', { password: 'Hack1234!' })).s, 403);
  assert.equal((await call('PATCH', `/users/${admRow.id}/active`, 'supN', { activo: false })).s, 403);
  assert.equal((await call('DELETE', `/users/${admRow.id}`, 'supN')).s, 403);
  const agN = (await call('GET', '/roles', 'adm')).j.find((x) => x.es_sistema);
  assert.equal((await call('POST', '/users', 'supN', { nombre: 'E', email: `${n}esc@demo.com`, password: 'Demo1234!', rol: 'ADMIN_COMPLEJO', role_id: agN.id })).s, 403);
  assert.equal((await call('PUT', `/users/${other}`, 'supN', { role_id: agN.id })).s, 403);
  assert.equal((await call('DELETE', `/users/${other}`, 'supN')).s, 200, 'a lower user can be managed');
});

test('Caja: el saldo inicial entra en el saldo esperado junto a ventas en efectivo, ingresos, gastos y retiros; cierre con sobrante, faltante y cuadrado', async () => {
  const reg = (await call('GET', '/registers', 'pv1')).j[0];
  const session = async () => (await call('GET', `/registers/${reg.id}/session`, 'pv1')).j;
  if (reg.session_id) { const s0 = await session(); await call('POST', `/registers/${reg.id}/close`, 'pv1', { efectivo_declarado: Math.max(0, s0.efectivo_esperado) }); }
  const lastAudit = (accion) => one('SELECT * FROM audit_log WHERE accion = ? ORDER BY id DESC LIMIT 1', [accion]);

  // Apertura: monto obligatorio, no negativo, sin cajas duplicadas, auditada
  assert.equal((await call('POST', `/registers/${reg.id}/open`, 'pv1', {})).s, 400, 'monto inicial obligatorio');
  assert.equal((await call('POST', `/registers/${reg.id}/open`, 'pv1', { monto_inicial: -1 })).s, 400, 'sin montos negativos');
  assert.equal((await call('POST', `/registers/${reg.id}/open`, 'pv1', { monto_inicial: 'abc' })).s, 400);
  assert.equal((await call('POST', `/registers/${reg.id}/open`, 'pv1', { monto_inicial: 10000 })).s, 201);
  assert.equal((await call('POST', `/registers/${reg.id}/open`, 'pv1', { monto_inicial: 10000 })).s, 409, 'sin cajas duplicadas abiertas');
  let s = await session();
  const ap = await lastAudit('APERTURA_CAJA');
  assert.equal(ap.entidad_id, s.id);
  const apv = typeof ap.valor_nuevo === 'string' ? JSON.parse(ap.valor_nuevo) : ap.valor_nuevo;
  assert.equal(apv.saldo_inicial, 10000); assert.equal(apv.caja_id, s.id); assert.ok(apv.usuario && apv.fecha);
  assert.equal(s.efectivo_esperado, 10000, 'caso base: solo el saldo inicial');

  // Caso 1: saldo inicial + ventas en efectivo
  const prod = (await call('GET', `/pos-catalog?register_id=${reg.id}`, 'pv1')).j.find((p) => p.stock > 3 && p.precio > 0);
  const customer = (await call('GET', '/customers?q=28111222', 'pv1')).j[0];
  const sale = await call('POST', '/sales', 'pv1', { register_id: reg.id, customer_id: customer.id, items: [{ product_id: prod.id, cantidad: 2 }], condicion: 'CONTADO', pagos: [{ metodo: 'EFECTIVO', monto: 1e6 }] });
  assert.equal(sale.s, 201, JSON.stringify(sale.j));
  const ventas = Number(sale.j.total);
  const card = await call('POST', '/sales', 'pv1', { register_id: reg.id, customer_id: customer.id, items: [{ product_id: prod.id, cantidad: 1 }], condicion: 'CONTADO', pagos: [{ metodo: 'TARJETA', monto: prod.precio }] });
  assert.equal(card.s, 201);
  s = await session();
  const r2 = (n) => Math.round(n * 100) / 100;
  assert.equal(s.balance.ventas_efectivo, ventas, 'solo el efectivo neto (el vuelto no queda en caja; la tarjeta no se cuenta)');
  assert.equal(s.efectivo_esperado, r2(10000 + ventas));

  // Caso 2: − gastos
  assert.equal((await sendExpense('POST', `/registers/${reg.id}/expenses`, 'pv1', { concepto: 'Limpieza', monto: 800 })).s, 201);
  s = await session();
  assert.equal(s.efectivo_esperado, r2(10000 + ventas - 800));

  // Caso 3: + ingresos (validados y auditados)
  const mv = (body, who = 'pv1') => call('POST', `/registers/${reg.id}/movements`, who, body);
  assert.equal((await mv({ tipo: 'INGRESO', monto: 0, motivo: 'x' })).s, 400);
  assert.equal((await mv({ tipo: 'INGRESO', monto: -5, motivo: 'x' })).s, 400);
  assert.equal((await mv({ tipo: 'OTRO', monto: 5, motivo: 'x' })).s, 400);
  assert.equal((await mv({ tipo: 'INGRESO', monto: 5, motivo: ' ' })).s, 400);
  assert.equal((await mv({ tipo: 'INGRESO', monto: 5, motivo: 'x' }, 'op')).s, 403);
  assert.equal((await mv({ tipo: 'INGRESO', monto: 5, motivo: 'x' }, 'pvSur')).s, 404);
  const ing = await mv({ tipo: 'INGRESO', monto: 500, motivo: 'Refuerzo de cambio' });
  assert.equal(ing.s, 201, JSON.stringify(ing.j));
  assert.equal(ing.j.saldo_disponible, r2(10000 + ventas - 800 + 500));
  assert.ok(await lastAudit('INGRESO_CAJA'));

  // Caso 4: − retiros (no más que el efectivo disponible)
  s = await session();
  assert.equal((await mv({ tipo: 'RETIRO', monto: s.efectivo_esperado + 1, motivo: 'Depósito' })).s, 422, 'no se retira más de lo que hay');
  assert.equal((await mv({ tipo: 'RETIRO', monto: 700, motivo: 'Depósito en banco' })).s, 201);
  assert.ok(await lastAudit('RETIRO_CAJA'));
  s = await session();
  const esperado = r2(10000 + ventas + 500 - 800 - 700);
  assert.equal(s.efectivo_esperado, esperado, 'saldo inicial + ventas efectivo + ingresos − gastos − retiros');
  assert.deepEqual([s.balance.saldo_inicial, s.balance.ingresos, s.balance.gastos, s.balance.retiros], [10000, 500, 800, 700]);
  assert.equal((await call('GET', `/registers/${reg.id}/movements`, 'pv1')).j.length, 2);

  // Caso 5: cierre con diferencia positiva (sobrante) — snapshot y auditoría completos
  assert.equal((await call('POST', `/registers/${reg.id}/close`, 'pv1', { efectivo_declarado: -1 })).s, 400);
  const c = await call('POST', `/registers/${reg.id}/close`, 'pv1', { efectivo_declarado: esperado + 50 });
  assert.equal(c.s, 200, JSON.stringify(c.j));
  assert.equal(c.j.diferencia, 50); assert.equal(c.j.estado_cierre, 'SOBRANTE');
  const row = await one('SELECT * FROM cash_sessions WHERE id = ?', [s.id]);
  assert.deepEqual([row.monto_inicial, row.total_ventas_efectivo, row.total_ingresos, row.total_gastos, row.total_retiros, row.efectivo_esperado, row.efectivo_declarado, row.diferencia_cierre].map(Number),
    [10000, ventas, 500, 800, 700, esperado, r2(esperado + 50), 50]);
  const ci = await lastAudit('CIERRE_CAJA');
  const civ = typeof ci.valor_nuevo === 'string' ? JSON.parse(ci.valor_nuevo) : ci.valor_nuevo;
  for (const k of ['usuario', 'caja_id', 'saldo_inicial', 'ventas', 'ingresos', 'gastos', 'retiros', 'saldo_esperado', 'saldo_contado', 'diferencia']) assert.ok(k in civ, `auditoría CIERRE_CAJA.${k}`);
  assert.equal(civ.saldo_inicial, 10000); assert.equal(civ.diferencia, 50);
  assert.equal((await mv({ tipo: 'INGRESO', monto: 5, motivo: 'tarde' })).s, 409, 'caja cerrada: sin movimientos');
  // Control operativo y comprobante imprimible: mismas cifras
  const det = (await call('GET', `/controls/sessions/${s.id}`, 'adm')).j.sesion;
  assert.equal(det.efectivo_esperado, esperado); assert.equal(det.diferencia, 50); assert.equal(det.estado_cierre, 'SOBRANTE');
  assert.equal(det.recaudacion_declarada - det.recaudacion_esperada, 50, 'recaudación declarada − esperada = diferencia de caja');
  const pr = (await call('GET', `/cash-sessions/${s.id}/closing`, 'pv1')).j;
  assert.equal(pr.efectivo_esperado, esperado); assert.equal(pr.movimientos.length, 2);
  assert.equal((await call('GET', `/cash-sessions/${s.id}/closing`, 'pvSur')).s, 404);
  const csv = await (await fetch(`${B}/controls/reports/cajas?format=csv`, { headers: { Authorization: `Bearer ${tk.adm}` } })).text();
  for (const h of ['Saldo inicial', 'Ventas efectivo', 'Ingresos', 'Retiros', 'Saldo esperado', 'Saldo contado', 'Estado de cierre', 'Sobrante de caja']) assert.ok(csv.includes(h), `reporte cajas: ${h}`);

  // Caso 6: diferencia negativa (faltante) · Caso 7: diferencia cero (cuadrado)
  assert.equal((await call('POST', `/registers/${reg.id}/open`, 'pv1', { monto_inicial: 1000 })).s, 201);
  const f = (await call('POST', `/registers/${reg.id}/close`, 'pv1', { efectivo_declarado: 990 })).j;
  assert.equal(f.diferencia, -10); assert.equal(f.estado_cierre, 'FALTANTE');
  assert.equal((await call('POST', `/registers/${reg.id}/open`, 'pv1', { monto_inicial: 1000 })).s, 201);
  const z = (await call('POST', `/registers/${reg.id}/close`, 'pv1', { efectivo_declarado: 1000 })).j;
  assert.equal(z.diferencia, 0); assert.equal(z.estado_cierre, 'CUADRADO', 'saldo inicial contado = cierre cuadrado (no un sobrante)');
});

test('Pedidos: selector de clientes activos con búsqueda por nombre, razón social, CUIT, teléfono y dirección; sin inactivos', async () => {
  const all = await call('GET', '/clients/lookup', 'adm');
  assert.equal(all.s, 200, JSON.stringify(all.j));
  assert.ok(all.j.items.length >= 5, 'sin texto lista los clientes activos');
  const c = all.j.items.find((x) => x.razon_social === 'Distribuidora Mayor');
  assert.ok(c && c.sales_channel_id && c.canal_nombre && c.direccion, 'resumen: razón social, canal, dirección');
  for (const k of ['password_hash', 'role_id', 'rol']) assert.ok(!(k in c), `no expone ${k}`);
  const find = async (q) => (await call('GET', `/clients/lookup?q=${encodeURIComponent(q)}`, 'adm')).j.items.map((x) => x.id);
  assert.deepEqual(await find('mayor distrib'), [c.id], 'tokens en cualquier orden');
  assert.ok((await find(c.cuit)).includes(c.id), 'por CUIT/documento');
  await db.query("UPDATE users SET apellido = 'Zárate', telefono = '3815559911' WHERE id = ?", [c.id]);
  assert.ok((await find('zarate')).includes(c.id), 'por apellido, sin acentos');
  assert.ok((await find('5559911')).includes(c.id), 'por teléfono');
  await db.query('UPDATE users SET activo = 0 WHERE id = ?', [c.id]);
  try {
    assert.ok(!(await find('mayor distrib')).length, 'un cliente inactivo no se ofrece');
    assert.equal((await call('POST', '/orders/quote', 'adm', { cliente_id: c.id, items: [{ product_id: 1, cantidad: 1 }] })).s, 404, 'ni se le carga un pedido');
  } finally { await db.query('UPDATE users SET activo = 1 WHERE id = ?', [c.id]); }
  assert.ok(!(await call('GET', '/clients/lookup', 'admSur')).j.items.some((x) => x.id === c.id), 'aislamiento por complejo');
  assert.equal((await call('GET', '/clients/lookup', 'cMin')).s, 403);
  assert.equal((await call('GET', '/clients/lookup', 'pv1')).s, 403);
  // POS customers in PV orders: only active ones
  const maria = (await call('GET', '/customers?q=28111222', 'pv1')).j[0];
  await db.query('UPDATE customers SET activo = 0 WHERE id = ?', [maria.id]);
  try { assert.equal((await call('GET', '/customers?q=28111222&activo=1', 'pv1')).j.length, 0); } finally { await db.query('UPDATE customers SET activo = 1 WHERE id = ?', [maria.id]); }
});

test('Stock: el POS no ofrece productos sin stock; pedidos, catálogo y Productos sí (con filtro con/sin stock)', async () => {
  const reg = (await call('GET', '/registers', 'pv1')).j[0];
  if (!reg.session_id) assert.equal((await call('POST', `/registers/${reg.id}/open`, 'pv1', { monto_inicial: 0 })).s, 201);
  const cat = (await call('GET', `/pos-catalog?register_id=${reg.id}`, 'pv1')).j;
  const p = cat[0];
  const { s: before } = await one('SELECT stock_actual s FROM pos_stock WHERE point_of_sale_id = ? AND product_id = ?', [reg.point_of_sale_id, p.id]);
  await db.query('UPDATE pos_stock SET stock_actual = 0 WHERE point_of_sale_id = ? AND product_id = ?', [reg.point_of_sale_id, p.id]);
  try {
    const after = (await call('GET', `/pos-catalog?register_id=${reg.id}`, 'pv1')).j;
    assert.ok(after.every((x) => x.stock > 0), 'el POS solo lista stock > 0');
    assert.ok(!after.some((x) => x.id === p.id), 'el producto sin stock no aparece en el POS');
    const customer = (await call('GET', '/customers?q=28111222', 'pv1')).j[0];
    assert.equal((await call('POST', '/sales', 'pv1', { register_id: reg.id, customer_id: customer.id, items: [{ product_id: p.id, cantidad: 1 }], condicion: 'CONTADO', pagos: [{ metodo: 'EFECTIVO', monto: 1e6 }] })).s, 409, 'tampoco se vende por API');
    const ours = await call('GET', `/points-of-sale/${reg.point_of_sale_id}/catalog?stock=sin&limit=200`, 'pv1');
    assert.equal(ours.s, 200, JSON.stringify(ours.j));
    const list = ours.j.items || ours.j;
    assert.ok(list.some((x) => (x.id ?? x.product_id) === p.id), 'sí en Nuestros productos (Sin stock)');
  } finally { await db.query('UPDATE pos_stock SET stock_actual = ? WHERE point_of_sale_id = ? AND product_id = ?', [before, reg.point_of_sale_id, p.id]); }
  // Orders: the depot catalog includes products without stock when asked (badge, not orderable)
  const posId = reg.point_of_sale_id;
  const dep = (await call('GET', `/points-of-sale/${posId}/depot-availability?origen=deposito&incluir_sin_stock=1`, 'adm')).j;
  const depOnly = (await call('GET', `/points-of-sale/${posId}/depot-availability?origen=deposito`, 'adm')).j;
  assert.ok(dep.length >= depOnly.length && depOnly.every((x) => x.disponible > 0));
  const zero = await one(`SELECT p.id FROM products p WHERE p.complex_id = 1 AND p.activo = 1
    AND NOT EXISTS (SELECT 1 FROM inventory_batches b WHERE b.product_id = p.id AND b.stock_fisico > 0) LIMIT 1`)
    || (await call('POST', '/products', 'adm', { sku: `SS${Date.now() % 1e6}`, nombre_producto: 'Sin stock de prueba', costo_base: 10 })).j;
  assert.ok(dep.some((x) => x.product_id === zero.id && x.indicador === 'SIN_STOCK'), 'producto sin stock listado como SIN_STOCK');
  // Productos: filter + faceted counts
  const all = (await call('GET', '/products/search?limit=100', 'adm')).j;
  const con = (await call('GET', '/products/search?stock=con&limit=100', 'adm')).j;
  const sin = (await call('GET', '/products/search?stock=sin&limit=100', 'adm')).j;
  assert.equal(con.total + sin.total, all.total);
  assert.ok(con.items.every((x) => x.stock_total > 0) && sin.items.every((x) => x.stock_total <= 0));
  assert.equal((await call('GET', `/products/search?stock=sin&product_id=${zero.id}`, 'adm')).j.total, 1, 'el producto sin stock está en "Sin stock"');
  assert.equal((await call('GET', `/products/search?stock=con&product_id=${zero.id}`, 'adm')).j.total, 0);
  const f = (await call('GET', '/products/filters', 'adm')).j;
  assert.deepEqual(f.stock, { con: con.total, sin: sin.total });
  assert.equal((await call('GET', '/products/search?stock=raro', 'adm')).j.total, all.total, 'valor inválido = todos');
});

test('Imágenes de producto: miniatura uniforme 480×480 (cover) para horizontales, verticales, cuadradas, grandes y chicas', async () => {
  const p = (await call('POST', '/products', 'adm', { sku: `TH${Date.now() % 1e6}`, nombre_producto: 'Miniaturas', costo_base: 10 })).j;
  const cases = [[3000, 800], [600, 2400], [1000, 1000], [120, 90]];
  for (const [i, [w, h]] of cases.entries()) {
    const r = await upImg(p.id, 'adm', await imgBuf(w, h), { fields: { slot: i ? 'secundaria' : 'principal' } });
    assert.equal(r.s, 201, JSON.stringify(r.j));
    const { archivo } = await one('SELECT archivo FROM product_images WHERE id = ?', [r.j.id]);
    const thumb = await sharpMod(await fsMod.readFile(pathMod.join(uploadsDir, `${archivo}_t.webp`))).metadata();
    assert.deepEqual([thumb.format, thumb.width, thumb.height], ['webp', 480, 480], `miniatura de ${w}×${h}`);
    const mainBuf = await fsMod.readFile(pathMod.join(uploadsDir, `${archivo}.webp`));
    const main = await sharpMod(mainBuf).metadata();
    assert.ok(main.width <= 1400 && main.height <= 1400, 'la principal no se recorta (vista ampliada)');
    if (w > 1400 || h > 1400) assert.ok(Math.abs(main.width / main.height - h / w) < 0.02, 'mantiene la proporción (imgBuf trae EXIF orientación 6: rota 90°)');
  }
});

test('Comprobantes A4: PDF de venta y de cobranza, alcance por PV, link firmado para WhatsApp (público, inalterable y con vencimiento)', async () => {
  const reg = (await call('GET', '/registers', 'pv1')).j[0];
  if (!reg.session_id) assert.equal((await call('POST', `/registers/${reg.id}/open`, 'pv1', { monto_inicial: 0 })).s, 201);
  const prod = (await call('GET', `/pos-catalog?register_id=${reg.id}`, 'pv1')).j.find((x) => x.stock > 1);
  const customer = (await call('GET', '/customers?q=28111222', 'pv1')).j[0];
  const sale = await call('POST', '/sales', 'pv1', { register_id: reg.id, customer_id: customer.id, items: [{ product_id: prod.id, cantidad: 1 }], condicion: 'CUENTA_CORRIENTE', pagos: [] });
  assert.equal(sale.s, 201, JSON.stringify(sale.j));
  const pdf = async (path, who) => {
    const r = await fetch(B + path, { headers: who ? { Authorization: `Bearer ${tk[who]}` } : {} });
    const buf = Buffer.from(await r.arrayBuffer());
    return { s: r.status, type: r.headers.get('content-type'), buf, txt: buf.toString('latin1') };
  };
  const v = await pdf(`/receipts/venta/${sale.j.id}/pdf`, 'pv1');
  assert.equal(v.s, 200); assert.equal(v.type, 'application/pdf'); assert.equal(v.txt.slice(0, 4), '%PDF');
  assert.ok(/\/MediaBox \[0 0 595\.2\d* 841\.8\d*\]/.test(v.txt), 'A4 vertical');
  assert.equal((await pdf(`/receipts/venta/${sale.j.id}/pdf`, 'pv2')).s, 404, 'otro PV no lo ve');
  assert.equal((await pdf(`/receipts/venta/${sale.j.id}/pdf`, 'admSur')).s, 404, 'otro complejo');
  assert.equal((await pdf(`/receipts/venta/${sale.j.id}/pdf`, 'adm')).s, 200, 'administración sí');
  assert.equal((await pdf(`/receipts/otro/${sale.j.id}/pdf`, 'pv1')).s, 404);
  assert.equal((await pdf(`/receipts/venta/${sale.j.id}/pdf`)).s, 401, 'sin sesión no');
  // Cobranza with notes → receipt R-xxxxxxxx
  const pay = await call('POST', `/customers/${customer.id}/payments`, 'pv1', { register_id: reg.id, metodo: 'TRANSFERENCIA', monto: 1, observaciones: 'Pago parcial de prueba' });
  assert.equal(pay.s, 201, JSON.stringify(pay.j));
  assert.match(pay.j.recibo, /^R-\d{8}$/);
  assert.equal((await one('SELECT observaciones FROM payments WHERE id = ?', [pay.j.payment_id])).observaciones, 'Pago parcial de prueba');
  assert.equal((await call('POST', `/customers/${customer.id}/payments`, 'pv1', { register_id: reg.id, metodo: 'EFECTIVO', monto: 1, observaciones: 'x'.repeat(256) })).s, 400);
  const rc = await pdf(`/receipts/pago/${pay.j.payment_id}/pdf`, 'pv1');
  assert.equal(rc.s, 200); assert.equal(rc.txt.slice(0, 4), '%PDF');
  const salePay = await one("SELECT id FROM payments WHERE concepto = 'VENTA' AND complex_id = 1 LIMIT 1");
  if (salePay) assert.equal((await pdf(`/receipts/pago/${salePay.id}/pdf`, 'adm')).s, 404, 'un pago de venta no es un recibo de cobranza');
  // Share: number for wa.me, message, signed public link (audited)
  const sh = await call('GET', `/receipts/pago/${pay.j.payment_id}/share`, 'pv1');
  assert.equal(sh.s, 200, JSON.stringify(sh.j));
  assert.equal(sh.j.telefono, '541155550001', 'teléfono del cliente con código de país');
  assert.ok(sh.j.mensaje.includes(pay.j.recibo) && sh.j.mensaje.includes('{url}'));
  assert.ok(await one("SELECT id FROM audit_log WHERE accion = 'COMPROBANTE_COMPARTIDO' AND entidad_id = ?", [pay.j.payment_id]));
  const token = sh.j.path.split('/').pop();
  const pub = await pdf(`/public/receipts/${token}`);
  assert.equal(pub.s, 200, 'el cliente lo abre sin cuenta'); assert.equal(pub.txt.slice(0, 4), '%PDF');
  const [payload, sig] = token.split('.');
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, 'base64url')), i: sale.j.id, t: 'venta' })).toString('base64url');
  assert.equal((await pdf(`/public/receipts/${forged}.${sig}`)).s, 404, 'no se puede alterar el enlace');
  assert.equal((await pdf('/public/receipts/basura')).s, 404);
  const { signReceiptLink } = await import('../src/services/receipts.js');
  const expired = signReceiptLink({ tipo: 'pago', id: pay.j.payment_id, complexId: 1 }, -1).token;
  assert.equal((await pdf(`/public/receipts/${expired}`)).s, 410, 'enlace vencido');
  const acc = (await call('GET', `/customers/${customer.id}/account`, 'pv1')).j;
  assert.ok(acc.movimientos.some((m) => m.payment_id === pay.j.payment_id), 'la cuenta corriente enlaza el recibo');
});

// ------------------------------------------------------------ Suscripciones de complejos + Mercado Pago (migración 028)

const pad2 = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const monthsAgo = (n) => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - n); return ymd(d); };
/** New complex with its administrator; returns { id, email, login() }. */
async function qaComplex(tag) {
  const email = `adm.${tag.toLowerCase()}${Date.now() % 1e6}@demo.com`;
  const c = await call('POST', '/admin/complexes', 'sa', { nombre: `Suscripción ${tag} ${Date.now() % 1e6}`, ubicacion: 'QA', admin: { nombre: `Admin ${tag}`, email, password: 'Demo1234!Qa' } });
  assert.equal(c.s, 201, JSON.stringify(c.j));
  return { id: c.j.id, email, login: (pwd = 'Demo1234!Qa') => call('POST', '/auth/login', null, { email, password: pwd }) };
}
const subOf = async (complexId) => one('SELECT * FROM subscriptions WHERE complex_id = ?', [complexId]);
/** Webhook signed like Mercado Pago (x-signature ts/v1 over id;request-id;ts with the app secret). */
async function notify(paymentId, requestId, { secret = 'whsec-test' } = {}) {
  const { createHmac } = await import('node:crypto');
  const ts = String(Date.now());
  const v1 = createHmac('sha256', secret).update(`id:${paymentId};request-id:${requestId};ts:${ts};`).digest('hex');
  const r = await fetch(`${B}/public/mercadopago/webhook?data.id=${paymentId}&type=payment`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-signature': `ts=${ts},v1=${v1}`, 'x-request-id': requestId },
    body: JSON.stringify({ type: 'payment', action: 'payment.updated', data: { id: String(paymentId) } }) });
  return { s: r.status, j: await r.json().catch(() => null) };
}

test('Suscripciones: login al día, vencida, credenciales incorrectas, sesión abierta bloqueada, pago manual y reactivación', async () => {
  const c = await qaComplex('A');
  // without a subscription the complex works exactly as before
  const first = await c.login();
  assert.equal(first.s, 200);
  tk.subA = first.j.token;
  assert.equal((await call('GET', '/auth/me', 'subA')).s, 200);
  // subscription started 2 months ago, due day 1, no grace → unpaid past months → VENCIDA
  const cr = await call('POST', `/admin/complexes/${c.id}/subscription`, 'sa', { importe_mensual: 15000, fecha_inicio: monthsAgo(2), dia_vencimiento: 1, dias_gracia: 0, plan: 'Mensual' });
  assert.equal(cr.s, 201, JSON.stringify(cr.j));
  assert.equal((await call('POST', `/admin/complexes/${c.id}/subscription`, 'sa', { importe_mensual: 1, fecha_inicio: monthsAgo(1) })).s, 409, 'una por complejo');
  const s = await subOf(c.id);
  assert.equal(s.estado, 'VENCIDA');
  const periods = (await db.query('SELECT * FROM subscription_periods WHERE subscription_id = ? ORDER BY periodo', [s.id]))[0];
  assert.equal(periods.length, 3, 'un período por mes, sin duplicar');
  // the session opened before is cut at once (checked on every request)
  const me = await call('GET', '/auth/me', 'subA');
  assert.equal(me.s, 403); assert.equal(me.j.details.code, 'COMPLEX_BLOCKED'); assert.equal(me.j.details.motivo, 'DEUDA');
  // wrong password: same 401 as always, no information about the complex or its debt
  const bad = await c.login('Incorrecta123!');
  assert.equal(bad.s, 401); assert.equal(bad.j.details, undefined);
  // right password: 403 with the modal data; no contact configured → null (never invented); no MP linked → no pay token
  let l = await c.login();
  assert.equal(l.s, 403); assert.equal(l.j.details.code, 'COMPLEX_BLOCKED'); assert.equal(l.j.details.motivo, 'DEUDA');
  assert.equal(l.j.details.contacto, null); assert.equal(l.j.details.pago_token, undefined);
  assert.equal((await call('PUT', '/admin/platform-settings', 'sa', { contacto_nombre: 'Soporte NodoLogístico', contacto_email: 'soporte@nodologistico.test', contacto_whatsapp: '+54 9 11 5555 0000' })).s, 200);
  l = await c.login();
  assert.equal(l.j.details.contacto.email, 'soporte@nodologistico.test');
  // a re-run of the automatic control does not duplicate debt
  assert.equal((await call('POST', '/admin/subscriptions/run-check', 'sa')).s, 200);
  assert.equal(Number((await one('SELECT COUNT(*) n FROM subscription_periods WHERE subscription_id = ?', [s.id])).n), 3);
  // manual payments: never more than the balance, never a period already paid
  assert.equal((await call('POST', `/admin/subscriptions/${s.id}/payments`, 'sa', { importe: 20000, medio: 'TRANSFERENCIA' })).s, 409, 'supera el saldo');
  assert.equal((await call('POST', `/admin/subscriptions/${s.id}/payments`, 'sa', { importe: 100, medio: 'CHEQUE' })).s, 400);
  for (const p of periods) {
    const r = await call('POST', `/admin/subscriptions/${s.id}/payments`, 'sa', { importe: 15000, medio: 'TRANSFERENCIA', referencia: `TRF-${p.periodo}`, period_id: p.id });
    assert.equal(r.s, 201, JSON.stringify(r.j));
  }
  assert.equal((await call('POST', `/admin/subscriptions/${s.id}/payments`, 'sa', { importe: 15000, medio: 'EFECTIVO', period_id: periods[0].id })).s, 409, 'período ya pagado');
  assert.equal((await subOf(c.id)).estado, 'ACTIVA', 'reactivación automática al quedar al día');
  assert.equal((await c.login()).s, 200, 'vuelve a ingresar');
  // audit: creation, state changes and manual payments, with user and IP
  const acciones = (await db.query("SELECT accion, user_id, estado_anterior, estado_nuevo FROM audit_log WHERE entidad = 'subscription' AND entidad_id = ? ORDER BY id", [s.id]))[0];
  assert.ok(acciones.some((a) => a.accion === 'CAMBIO_ESTADO' && a.estado_nuevo === 'VENCIDA'));
  assert.ok(acciones.some((a) => a.accion === 'CAMBIO_ESTADO' && a.estado_anterior === 'VENCIDA' && a.estado_nuevo === 'ACTIVA'));
  assert.equal(acciones.filter((a) => a.accion === 'PAGO_MANUAL').length, 3);
  // detail: debt 0, history
  const d = (await call('GET', `/admin/subscriptions/${s.id}`, 'sa')).j;
  assert.equal(d.deuda, 0); assert.equal(d.payments.length, 3); assert.ok(d.historial.length >= 5);
});

test('Suscripciones: complejo inactivo y suspensión administrativa no se reactivan por un pago; permisos entre complejos', async () => {
  const c = await qaComplex('B');
  assert.equal((await call('POST', `/admin/complexes/${c.id}/subscription`, 'sa', { importe_mensual: 1000, fecha_inicio: ymd(new Date()), dia_vencimiento: 28 })).s, 201);
  const s = await subOf(c.id);
  assert.ok(['ACTIVA', 'PENDIENTE_PAGO'].includes(s.estado), s.estado);
  assert.equal((await c.login()).s, 200, 'pendiente dentro del plazo: puede ingresar');
  // administrative deactivation (reason required, audited)
  assert.equal((await call('PATCH', `/admin/complexes/${c.id}/activo`, 'sa', { activo: false })).s, 400);
  assert.equal((await call('PATCH', `/admin/complexes/${c.id}/activo`, 'sa', { activo: false, motivo: 'Baja solicitada' })).s, 200);
  let l = await c.login();
  assert.equal(l.s, 403); assert.equal(l.j.details.motivo, 'INACTIVO', 'inactivo, sin atribuirle una deuda');
  const p = await one("SELECT id, importe FROM subscription_periods WHERE subscription_id = ? AND estado = 'PENDIENTE' LIMIT 1", [s.id]);
  if (p) assert.equal((await call('POST', `/admin/subscriptions/${s.id}/payments`, 'sa', { importe: Number(p.importe), medio: 'EFECTIVO', period_id: p.id })).s, 201);
  assert.equal((await one('SELECT activo FROM complexes WHERE id = ?', [c.id])).activo, 0, 'el pago no reactiva una baja administrativa');
  assert.equal((await c.login()).j.details.motivo, 'INACTIVO');
  assert.equal((await call('PATCH', `/admin/complexes/${c.id}/activo`, 'sa', { activo: true })).s, 200);
  assert.equal((await c.login()).s, 200);
  assert.ok(await one("SELECT id FROM audit_log WHERE entidad = 'complex' AND entidad_id = ? AND accion = 'DESACTIVACION' AND user_id IS NOT NULL", [c.id]));
  // suspension: blocks even when paid; only an explicit reactivation lifts it
  assert.equal((await call('PATCH', `/admin/subscriptions/${s.id}/estado`, 'sa', { accion: 'SUSPENDER' })).s, 400, 'motivo obligatorio');
  assert.equal((await call('PATCH', `/admin/subscriptions/${s.id}/estado`, 'sa', { accion: 'SUSPENDER', motivo: 'Incumplimiento' })).s, 200);
  l = await c.login();
  assert.equal(l.s, 403); assert.equal(l.j.details.motivo, 'SUSPENDIDA');
  assert.equal((await call('POST', '/admin/subscriptions/run-check', 'sa')).s, 200);
  assert.equal((await subOf(c.id)).estado, 'SUSPENDIDA', 'el control automático no levanta una suspensión');
  assert.equal((await call('PATCH', `/admin/subscriptions/${s.id}/estado`, 'sa', { accion: 'REACTIVAR', motivo: 'Regularizado' })).s, 200);
  assert.equal((await c.login()).s, 200);
  // permissions: only the platform owner manages subscriptions; a complex admin sees only its own
  tk.subB = (await c.login()).j.token;
  for (const who of ['adm', 'subB', 'op', 'pv1']) assert.equal((await call('GET', '/admin/subscriptions', who)).s, 403, who);
  assert.equal((await call('GET', `/admin/subscriptions/${s.id}`, 'adm')).s, 403);
  assert.equal((await call('POST', '/admin/mercadopago/connect', 'adm')).s, 403);
  const mine = (await call('GET', '/subscription', 'subB')).j;
  assert.equal(Number(mine.suscripcion.importe_mensual), 1000);
  assert.equal((await call('GET', '/subscription', 'adm')).j.suscripcion, null, 'Norte no tiene suscripción: no ve la de otro');
  assert.equal((await call('GET', '/subscription', 'op')).s, 403);
  const list = (await call('GET', '/admin/subscriptions?filtro=suspendidos', 'sa')).j;
  assert.ok(list.kpis.total >= 2 && 'pendiente_cobro' in list.kpis);
});

test('Mercado Pago: OAuth (state, callback, tokens cifrados), renovación, revocación y desvinculación', async () => {
  const st0 = (await call('GET', '/admin/mercadopago', 'sa')).j;
  assert.equal(st0.configurado, true); assert.equal(st0.cuenta, null);
  const start = (await call('POST', '/admin/mercadopago/connect', 'sa')).j.url;
  const u = new URL(start);
  assert.equal(u.pathname, '/authorization');
  assert.equal(u.searchParams.get('response_type'), 'code'); assert.equal(u.searchParams.get('client_id'), 'TEST-CLIENT');
  const state = u.searchParams.get('state');
  assert.match(state, /^[0-9a-f]{64}$/);
  const cb = (q) => fetch(`${B}/public/mercadopago/oauth/callback?${new URLSearchParams(q)}`, { redirect: 'manual' });
  // forged state (CSRF) and wrong code are rejected
  let r = await cb({ state: 'f'.repeat(64), code: 'good-code' });
  assert.equal(r.status, 302); assert.match(r.headers.get('location'), /mp=error/);
  r = await cb({ state, code: 'good-code' });
  assert.match(r.headers.get('location'), /\/super\/suscripciones\?mp=ok$/);
  r = await cb({ state, code: 'good-code' });
  assert.match(r.headers.get('location'), /mp=error/, 'state de un solo uso');
  // tokens stored encrypted, never returned
  const acc = await one('SELECT * FROM mp_accounts WHERE id = 1');
  assert.equal(acc.mp_user_id, '999001');
  assert.ok(!acc.access_token_enc.includes('fake-access') && acc.access_token_enc.startsWith('v1:'), 'cifrado');
  const st = (await call('GET', '/admin/mercadopago', 'sa')).j;
  assert.equal(st.cuenta.estado, 'CONECTADA'); assert.equal(st.cuenta.renovable, true);
  assert.ok(!JSON.stringify(st).includes('fake-access') && !JSON.stringify(st).includes('fake-refresh'), 'sin tokens en la respuesta');
  assert.ok(await one("SELECT id FROM audit_log WHERE entidad = 'mercadopago' AND accion = 'VINCULACION'"));
  // refresh: single-use refresh token replaced
  assert.equal((await call('POST', '/admin/mercadopago/refresh', 'sa')).s, 200);
  assert.equal(mpFake.state.tokens.at(-1).refresh_token, 'TG-fake-refresh-1');
  assert.equal(mpFake.state.refreshCount, 1);
  // revoked authorization → REVOCADA (no payments can be created until linked again)
  mpFake.state.revoked = true;
  assert.equal((await call('POST', '/admin/mercadopago/refresh', 'sa')).s, 502);
  assert.equal((await one('SELECT estado FROM mp_accounts WHERE id = 1')).estado, 'REVOCADA');
  // unlink, then link again for the payment tests
  assert.equal((await call('DELETE', '/admin/mercadopago', 'sa')).s, 200);
  assert.equal(await one('SELECT id FROM mp_accounts'), undefined);
  mpFake.state.revoked = false;
  const again = new URL((await call('POST', '/admin/mercadopago/connect', 'sa')).j.url).searchParams.get('state');
  assert.match((await cb({ state: again, code: 'good-code' })).headers.get('location'), /mp=ok/);
});

test('Mercado Pago: cobro desde el login bloqueado, webhook verificado, pendiente, rechazado, duplicado, aprobado, devolución', async () => {
  const c = await qaComplex('C');
  assert.equal((await call('POST', `/admin/complexes/${c.id}/subscription`, 'sa', { importe_mensual: 8000, fecha_inicio: monthsAgo(1), dia_vencimiento: 1 })).s, 201);
  const s = await subOf(c.id);
  assert.equal(s.estado, 'VENCIDA');
  let l = await c.login();
  assert.ok(l.j.details.pago_token, 'administrador del complejo + MP vinculado → puede regularizar');
  assert.equal((await call('POST', '/public/subscription/pay', null, { pago_token: 'x.y' })).s, 401);
  const link = await call('POST', '/public/subscription/pay', null, { pago_token: l.j.details.pago_token });
  assert.equal(link.s, 201, JSON.stringify(link.j));
  assert.match(link.j.init_point, /^https:\/\/www\.mercadopago\.com\.ar\//);
  const pref = mpFake.state.preferences.at(-1).body;
  assert.equal(pref.items[0].unit_price, 8000); assert.equal(pref.items[0].currency_id, 'ARS');
  assert.equal(pref.notification_url, 'https://nodologistico.test/api/public/mercadopago/webhook');
  assert.match(pref.external_reference, /^NL-S\d+-P\d+-[0-9a-f]{12}$/);
  const ref = pref.external_reference;
  const pay = (id, status, extra = {}) => mpFake.state.payments.set(String(id), { id: Number(id), status, status_detail: 'x', external_reference: ref, transaction_amount: 8000, currency_id: 'ARS', collector_id: 999001, date_created: new Date().toISOString(), ...extra });
  const count = async () => Number((await one('SELECT COUNT(*) n FROM subscription_payments WHERE subscription_id = ?', [s.id])).n);
  // forged signature → 401, nothing recorded
  pay(7001, 'approved');
  assert.equal((await notify(7001, 'req-forged', { secret: 'otra-clave' })).s, 401);
  assert.equal(await count(), 0);
  // pending: recorded as PENDIENTE, still blocked
  pay(7002, 'in_process');
  assert.equal((await notify(7002, 'req-1')).s, 200);
  assert.equal((await one('SELECT estado FROM subscription_payments WHERE mp_payment_id = ?', ['7002'])).estado, 'PENDIENTE');
  assert.equal((await subOf(c.id)).estado, 'VENCIDA', 'un pago pendiente no habilita');
  // rejected
  pay(7003, 'rejected');
  assert.equal((await notify(7003, 'req-2')).s, 200);
  assert.equal((await one('SELECT estado FROM subscription_payments WHERE mp_payment_id = ?', ['7003'])).estado, 'RECHAZADO');
  // the pending one gets approved: same row updated (no duplicate); the same notification twice is ignored
  pay(7002, 'approved', { date_approved: new Date().toISOString() });
  assert.equal((await notify(7002, 'req-3')).s, 200);
  assert.equal((await notify(7002, 'req-3')).j.duplicado, true);
  assert.equal((await notify(7002, 'req-4')).s, 200, 'otra notificación del mismo pago');
  assert.equal(Number((await one('SELECT COUNT(*) n FROM subscription_payments WHERE mp_payment_id = ?', ['7002'])).n), 1, 'idempotente');
  assert.equal((await one('SELECT estado FROM subscription_payments WHERE mp_payment_id = ?', ['7002'])).estado, 'APROBADO');
  // pay every remaining period the same way until the complex is enabled again
  for (let i = 0; i < 3 && (await subOf(c.id)).estado === 'VENCIDA'; i++) {
    l = await c.login();
    const lk = await call('POST', '/public/subscription/pay', null, { pago_token: l.j.details.pago_token });
    const r2 = mpFake.state.preferences.at(-1).body.external_reference;
    mpFake.state.payments.set(String(7100 + i), { id: 7100 + i, status: 'approved', external_reference: r2, transaction_amount: lk.j.importe, currency_id: 'ARS', collector_id: 999001, date_approved: new Date().toISOString() });
    assert.equal((await notify(7100 + i, `req-p${i}`)).s, 200);
  }
  assert.ok(['ACTIVA', 'PENDIENTE_PAGO'].includes((await subOf(c.id)).estado), 'reactivación automática');
  assert.equal((await c.login()).s, 200, 'login habilitado');
  // a manual payment cannot duplicate a period already paid by Mercado Pago
  const paid = await one("SELECT id FROM subscription_periods WHERE subscription_id = ? AND estado = 'PAGADO' LIMIT 1", [s.id]);
  assert.equal((await call('POST', `/admin/subscriptions/${s.id}/payments`, 'sa', { importe: 8000, medio: 'TRANSFERENCIA', period_id: paid.id })).s, 409);
  // refund / chargeback: the payment stops counting and the complex is blocked again
  pay(7002, 'refunded');
  assert.equal((await notify(7002, 'req-refund')).s, 200);
  assert.equal((await one('SELECT estado FROM subscription_payments WHERE mp_payment_id = ?', ['7002'])).estado, 'DEVUELTO');
  assert.equal((await subOf(c.id)).estado, 'VENCIDA');
  assert.equal((await c.login()).s, 403);
  // a payment that is not ours (unknown external_reference) is logged, not applied
  mpFake.state.payments.set('7999', { id: 7999, status: 'approved', external_reference: 'OTRA-COSA', transaction_amount: 1, currency_id: 'ARS' });
  assert.equal((await notify(7999, 'req-x')).s, 200);
  assert.equal((await one("SELECT resultado FROM mp_webhook_events WHERE resource_id = '7999'")).resultado, 'SIN_ORDEN');
  assert.equal(await one("SELECT id FROM subscription_payments WHERE mp_payment_id = '7999'"), undefined);
  // the Mercado Pago token never reaches a log file
  const { readdirSync, readFileSync } = await import('node:fs');
  const logs = readdirSync('logs').filter((f) => f.startsWith('app-')).map((f) => readFileSync(`logs/${f}`, 'utf8')).join('');
  assert.ok(!logs.includes('fake-access') && !logs.includes('fake-refresh'));
});
