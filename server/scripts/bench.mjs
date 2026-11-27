/**
 * Benchmark de volumen (F5). Usa una base APARTE (DB_NAME=depositos_bench): no toca la base de trabajo.
 *   node scripts/bench.mjs            → crea datos y mide
 *   node scripts/bench.mjs --skip-data → solo mide (reutiliza la base de benchmark)
 * Volumen: 2.000 productos, 10.000 ubicaciones, 100.000 lotes (1 ubicación c/u), 100.000 movimientos, 6.000 filas de stock en PV.
 * Mide los endpoints reales por HTTP (p50 / p95 / máx de N corridas) e imprime EXPLAIN de las consultas críticas.
 */
import { spawn, spawnSync } from 'node:child_process';
import mysql from 'mysql2/promise';
import 'dotenv/config';

const DB = 'depositos_bench';
const PORT = 4200;
const B = `http://127.0.0.1:${PORT}/api`;
const env = { ...process.env, DB_NAME: DB, PORT: String(PORT), PUBLIC_ORDER_LIMIT: '100000', PUBLIC_PDF_LIMIT: '100000' };
const RUNS = Number(process.env.BENCH_RUNS || 15);

const sh = (args) => { const r = spawnSync(process.execPath, args, { env, stdio: 'inherit' }); if (r.status) process.exit(r.status); };

async function buildData() {
  console.log('▶ Recreando base de benchmark + seed demo…');
  sh(['db/migrate.js', '--reset']);
  sh(['db/seed.js']);
  const db = await mysql.createConnection({ host: env.DB_HOST, port: env.DB_PORT, user: env.DB_USER, password: env.DB_PASSWORD, database: DB, multipleStatements: true });
  await db.query('SET SESSION cte_max_recursion_depth = 200000');
  const t0 = Date.now();
  console.log('▶ Generando volumen sintético en el Complejo Norte (id 1)…');
  await db.query(`
    INSERT INTO products (complex_id, sku, nombre_producto, costo_base, unidad_medida, alicuota_iva)
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000)
    SELECT 1, CONCAT('BN', LPAD(i, 5, '0')), CONCAT('Producto volumen ', i), 100 + (i % 900), 'UN', IF(i % 3 = 0, 10.5, 21) FROM n;

    INSERT INTO product_prices (price_list_id, product_id, precio, margen_aplicado)
    SELECT pl.id, p.id, ROUND(p.costo_base * 1.35, 2), 35 FROM products p JOIN price_lists pl ON pl.complex_id = 1 AND pl.es_base = 1
     WHERE p.sku LIKE 'BN%';

    INSERT IGNORE INTO storage_locations (complex_id, pasillo, modulo, nivel, posicion, capacidad)
    WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 9999)
    SELECT 1, CHAR(67 + FLOOR(i / 500)), 1 + FLOOR((i % 500) / 20), 1 + FLOOR((i % 20) / 4), 1 + (i % 4), NULL FROM n;

    DROP TEMPORARY TABLE IF EXISTS tmp_loc;
    CREATE TEMPORARY TABLE tmp_loc (rn INT PRIMARY KEY, id INT) AS
      SELECT ROW_NUMBER() OVER (ORDER BY id) - 1 AS rn, id FROM storage_locations WHERE complex_id = 1 AND pasillo NOT IN ('A','B','R');
    DROP TEMPORARY TABLE IF EXISTS tmp_prod;
    CREATE TEMPORARY TABLE tmp_prod (rn INT PRIMARY KEY, id INT) AS
      SELECT ROW_NUMBER() OVER (ORDER BY id) - 1 AS rn, id FROM products WHERE sku LIKE 'BN%';

    INSERT INTO inventory_batches (product_id, numero_lote, fecha_elaboracion, fecha_vencimiento, stock_fisico, created_at)
    WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 99999)
    SELECT p.id, CONCAT('V', LPAD(n.i, 6, '0')), CURDATE() - INTERVAL 30 DAY,
           IF(n.i % 7 = 0, NULL, CURDATE() + INTERVAL (n.i % 400) - 20 DAY), 10 + (n.i % 90), NOW() - INTERVAL (n.i % 300) DAY
      FROM n JOIN tmp_prod p ON p.rn = n.i % 2000;

    SET @nloc = (SELECT COUNT(*) FROM tmp_loc);
    INSERT INTO batch_locations (batch_id, location_id, cantidad, fecha_ingreso)
    SELECT b.id, l.id, b.stock_fisico, b.created_at
      FROM inventory_batches b JOIN products p ON p.id = b.product_id AND p.sku LIKE 'BN%'
      JOIN tmp_loc l ON l.rn = b.id % @nloc;

    INSERT INTO stock_movements (complex_id, tipo, product_id, batch_id, location_id, cantidad, observacion, created_at)
    SELECT 1, 'INGRESO', b.product_id, b.id, bl.location_id, bl.cantidad, 'bench', b.created_at
      FROM inventory_batches b JOIN batch_locations bl ON bl.batch_id = b.id JOIN products p ON p.id = b.product_id AND p.sku LIKE 'BN%';

    INSERT INTO pos_stock (point_of_sale_id, product_id, stock_actual, stock_minimo, stock_optimo)
    SELECT pos.id, p.id, 5 + (p.id % 40), 20, 50 FROM points_of_sale pos JOIN products p ON p.complex_id = pos.complex_id AND p.sku LIKE 'BN%'
     WHERE pos.complex_id = 1;
    ANALYZE TABLE products, inventory_batches, batch_locations, storage_locations, stock_movements, pos_stock, product_prices;
  `);
  const [[c]] = await db.query(`SELECT (SELECT COUNT(*) FROM products) productos, (SELECT COUNT(*) FROM storage_locations) ubicaciones,
    (SELECT COUNT(*) FROM inventory_batches) lotes, (SELECT COUNT(*) FROM batch_locations) lote_ubic, (SELECT COUNT(*) FROM stock_movements) movimientos`);
  console.log(`  ${JSON.stringify(c)}  (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  await db.end();
}

async function call(method, path, token, body) {
  const t = performance.now();
  const r = await fetch(B + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const buf = await r.arrayBuffer();
  return { s: r.status, ms: performance.now() - t, j: r.headers.get('content-type')?.includes('json') ? JSON.parse(Buffer.from(buf).toString()) : null, bytes: buf.byteLength };
}

const pct = (arr, p) => { const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]; };

async function measure(label, fn) {
  await fn(); // calentamiento
  const ms = [];
  let last;
  for (let i = 0; i < RUNS; i++) { last = await fn(i); ms.push(last.ms); if (last.s >= 400) break; }
  const row = { endpoint: label, status: last.s, p50: Math.round(pct(ms, 50)), p95: Math.round(pct(ms, 95)), max: Math.round(Math.max(...ms)), kb: Math.round((last.bytes || 0) / 1024) };
  console.log(`  ${row.status === 200 || row.status === 201 ? '✓' : '✗'} ${label.padEnd(44)} p50 ${String(row.p50).padStart(5)} ms   p95 ${String(row.p95).padStart(5)} ms   max ${String(row.max).padStart(5)} ms   ${row.kb} KB`);
  return row;
}

async function explain() {
  const db = await mysql.createConnection({ host: env.DB_HOST, port: env.DB_PORT, user: env.DB_USER, password: env.DB_PASSWORD, database: DB });
  const { AVAILABLE_STOCK_SQL, ROTATION_ORDER } = await import('../src/services/stock.js');
  const [[p]] = await db.query(`SELECT id FROM products WHERE sku = 'BN01000'`);
  const checks = {
    'FEFO picking (1 producto, 50 lotes)': [`SELECT bl.id FROM batch_locations bl JOIN inventory_batches b ON b.id = bl.batch_id JOIN storage_locations sl ON sl.id = bl.location_id
       WHERE b.product_id = ? AND sl.complex_id = 1 AND bl.cantidad > bl.cantidad_reservada AND bl.deleted_at IS NULL AND sl.estado_operativo = 'HABILITADA'
       ORDER BY ${ROTATION_ORDER.FEFO}`, [p.id]],
    'Disponible por producto (IN)': [`SELECT * FROM (${AVAILABLE_STOCK_SQL}) dep WHERE dep.product_id IN (?)`, [[p.id]]],
    'Movimientos recientes del complejo': ['SELECT id FROM stock_movements WHERE complex_id = 1 ORDER BY id DESC LIMIT 200', []],
  };
  console.log('\n▶ EXPLAIN ANALYZE (consultas críticas)');
  for (const [label, [sql, params]] of Object.entries(checks)) {
    const [rows] = await db.query(`EXPLAIN ANALYZE ${sql}`, params);
    const plan = rows[0]['EXPLAIN'];
    const full = /Table scan on (b|bl|sl|stock_movements)\b/.test(plan);
    console.log(`  ${full ? '⚠ TABLE SCAN' : '✓ índices   '} ${label}: ${plan.split('\n')[0].trim().slice(0, 120)}`);
    if (process.argv.includes('--verbose') || full) console.log(plan.split('\n').slice(0, 12).map((l) => `      ${l}`).join('\n'));
  }
  await db.end();
}

if (!process.argv.includes('--skip-data')) await buildData();
const server = spawn(process.execPath, ['src/index.js'], { env, stdio: ['ignore', 'ignore', 'inherit'] });
try {
  for (let i = 0; i < 40; i++) { try { if ((await fetch(`${B}/health`)).ok) break; } catch { /* iniciando */ } await new Promise((r) => setTimeout(r, 250)); }
  const login = async (email) => (await call('POST', '/auth/login', null, { email, password: 'Demo1234!' })).j.token;
  const adm = await login('admin.norte@demo.com');
  const op = await login('operario.norte@demo.com');
  const pv = await login('pv1.norte@demo.com');
  const prod = (await call('GET', '/inventory/stock?q=BN01000', op)).j[0];
  const regs = (await call('GET', '/registers', pv)).j;
  await call('POST', `/registers/${regs[0].id}/open`, pv, { monto_inicial: 0 });
  const customer = (await call('GET', '/customers?q=28111222', pv)).j[0];
  const posProd = (await call('GET', `/pos-catalog?register_id=${regs[0].id}`, pv)).j.find((x) => x.sku === 'BN00500');

  console.log(`\n▶ Endpoints (${RUNS} corridas c/u)`);
  const rows = [];
  rows.push(await measure('GET /public/catalog/:slug (2.008 productos)', () => call('GET', '/public/catalog/complejo-norte')));
  rows.push(await measure('GET /catalog (cliente B2B)', () => call('GET', '/catalog?channel_id=1', adm)));
  rows.push(await measure('GET /inventory/stock?product_id', () => call('GET', `/inventory/stock?product_id=${prod.product_id}`, op)));
  rows.push(await measure('GET /inventory/stock?q= (búsqueda)', () => call('GET', '/inventory/stock?q=V0001', op)));
  rows.push(await measure('GET /locations?pasillo=C (500)', () => call('GET', '/locations?pasillo=C', op)));
  rows.push(await measure('GET /locations/summary', () => call('GET', '/locations/summary', op)));
  rows.push(await measure('GET /dashboard', () => call('GET', '/dashboard', adm)));
  rows.push(await measure('GET /dashboard/logistics', () => call('GET', '/dashboard/logistics', op)));
  rows.push(await measure('GET /stock-movements (últimos 200)', () => call('GET', '/stock-movements', op)));
  rows.push(await measure('GET /replenishment/suggestions', () => call('GET', '/replenishment/suggestions', op)));
  rows.push(await measure('GET /location-tasks', () => call('GET', '/location-tasks', op)));
  rows.push(await measure('GET /pos-catalog (POS)', () => call('GET', `/pos-catalog?register_id=${regs[0].id}`, pv)));
  rows.push(await measure('Transferencia: crear+preparar+despachar', async () => {
    const t0 = performance.now();
    const t = (await call('POST', '/transfers', op, { tipo_origen: 'REPOSICION_DEPOSITO', point_of_sale_id: 1, items: [{ product_id: prod.product_id, cantidad: 5 }] })).j;
    await call('POST', `/transfers/${t.id}/prepare`, op);
    const d = await call('POST', `/transfers/${t.id}/dispatch`, op);
    return { ...d, ms: performance.now() - t0 };
  }));
  rows.push(await measure('POST /sales (venta contado)', () => call('POST', '/sales', pv, {
    register_id: regs[0].id, customer_id: customer.id, items: [{ product_id: posProd.id, cantidad: 1 }], pagos: [{ metodo: 'EFECTIVO', monto: posProd.precio }],
  })));
  rows.push(await measure('GET revista.pdf', () => call('GET', '/public/catalog/complejo-norte/revista.pdf?destacados=0&categorias=1')));
  await explain();
  const slow = rows.filter((r) => r.p95 > 500);
  console.log(slow.length ? `\n⚠ ${slow.length} endpoint(s) con p95 > 500 ms` : '\n✓ Todos los endpoints con p95 ≤ 500 ms');
} finally {
  server.kill();
}
