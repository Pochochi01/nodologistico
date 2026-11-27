/**
 * Test seed for the re-entry flow (DEMO data: npm run db:reset). Uses the API (all the real validations):
 *   replenishment of 20 → prepare → dispatch → receipt at the PV → 12 returned (partial) → by-article re-entry of 1.
 * Idempotent per run: each run creates a new replenishment; it does not modify existing data.
 *
 *   npm run seed:reingresos                       (API at http://127.0.0.1:$PORT/api, demo users)
 *   npm run seed:reingresos -- --api http://host:4000/api --admin admin.norte@demo.com --pv pv1.norte@demo.com
 * Requires the API to be running (npm run dev) and the demo users (password Demo1234!).
 */
import 'dotenv/config';

const arg = (k, def) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : def; };
const API = arg('api', `http://127.0.0.1:${process.env.PORT || 4000}/api`);
const PASS = arg('password', 'Demo1234!');

async function call(token, method, path, body) {
  const r = await fetch(API + path, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status} ${j?.error || ''}`);
  return j;
}
const login = async (email) => (await call(null, 'POST', '/auth/login', { email, password: PASS })).token;

try {
  const adm = await login(arg('admin', 'admin.norte@demo.com'));
  const pv = await login(arg('pv', 'pv1.norte@demo.com'));
  const pos = (await call(pv, 'GET', '/auth/me')).point_of_sale_id;
  const prod = (await call(adm, 'GET', `/points-of-sale/${pos}/depot-availability?asignados=1`)).find((p) => p.disponible_transferencia >= 20);
  if (!prod) throw new Error('No hay un producto asignado con 20 unidades disponibles en el depósito');
  const reasons = await call(pv, 'GET', '/return-reasons');
  const reason = (code) => reasons.find((r) => r.codigo === code).id;

  const t = await call(adm, 'POST', '/transfers', { tipo_origen: 'REPOSICION_DEPOSITO', point_of_sale_id: pos, items: [{ product_id: prod.product_id, cantidad: 20 }], observaciones: 'Seed de reingresos' });
  await call(adm, 'POST', `/transfers/${t.id}/prepare`, {});
  await call(adm, 'POST', `/transfers/${t.id}/dispatch`, {});
  await call(pv, 'POST', `/transfers/${t.id}/receive`, {});
  const r1 = await call(pv, 'POST', '/returns', { modalidad: 'REPOSICION', transfer_id: t.id, reason_id: reason('NO_VENDIDO'), observaciones: 'Se vendieron 8 de 20', items: [{ product_id: prod.product_id, cantidad: 12 }] });
  const r2 = await call(pv, 'POST', '/returns', { modalidad: 'ARTICULO', reason_id: reason('EXCESO_STOCK'), items: [{ product_id: prod.product_id, cantidad: 1 }] });
  console.table([
    { paso: 'Reposición', numero: t.numero, producto: prod.nombre_producto, unidades: 20 },
    { paso: 'Reingreso por reposición', numero: r1.numero, estado_reposicion: r1.transfer_estado, unidades: r1.unidades },
    { paso: 'Reingreso por artículo', numero: r2.numero, unidades: r2.unidades },
  ]);
} catch (e) {
  console.error(`Error: ${e.message}`);
  process.exitCode = 1;
}
