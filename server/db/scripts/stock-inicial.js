/**
 * Initial depot stock: leaves EVERY active product of a complex with the target quantity in the depot.
 * Idempotent and transactional. Uses the WMS model (stock lives in batch_locations):
 *   - an "STOCK-INICIAL" batch per product, in a staging location (default INI-01-01-01, created if missing);
 *   - per product: delta = target − total current depot stock. Only the initial batch is adjusted
 *     (if it exists it is updated, if not it is created); other batches are left untouched.
 *     If the other batches alone already exceed the target, the product is skipped and reported.
 *   - each delta is recorded as an AJUSTE movement (user, date, product, batch, location) and the whole
 *     operation as an audit_log entry (STOCK_INICIAL).
 *   - a second run makes no changes (delta 0).
 *
 * Usage:
 *   npm run stock:inicial -- --complejo "MotoRepuestos Prieto" --cantidad 100 [--dry-run]
 *   npm run stock:inicial -- --complejo "MotoRepuestos Prieto" --rollback [--dry-run]
 * Options: --ubicacion A-01-01-01 (existing location to use instead of the staging one)
 *          --usuario admin@x.com  (user the movements are attributed to; default: the complex's first admin)
 * --rollback brings the initial batch to 0 (or to what is reserved) with AJUSTE movements; it does not touch other batches.
 */
import mysql from 'mysql2/promise';
import 'dotenv/config';
import { recordMovements } from '../../src/services/stock.js';
import { audit } from '../../src/services/audit.js';
import { logEvent } from '../../src/utils/logger.js';

const LOTE = 'STOCK-INICIAL';
const STAGING = { pasillo: 'INI', modulo: 1, nivel: 1, posicion: 1, descripcion: 'Stock inicial (carga masiva)' };
const CHUNK = 1000;

function args(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const k = argv[i].slice(2);
    const v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
    out[k] = v;
  }
  return out;
}

const a = args(process.argv.slice(2));
const rollback = Boolean(a.rollback);
const dryRun = Boolean(a['dry-run']);
const objetivo = rollback ? 0 : Number(a.cantidad);
if (!a.complejo || a.complejo === true) { console.error('Indique --complejo "Nombre"'); process.exit(1); }
if (!rollback && !(Number.isInteger(objetivo) && objetivo >= 0 && objetivo <= 1_000_000)) { console.error('Indique --cantidad (entero ≥ 0)'); process.exit(1); }

const db = await mysql.createConnection({
  host: process.env.DB_HOST || 'localhost', port: Number(process.env.DB_PORT || 3306), user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '', database: process.env.DB_NAME || 'depositos_distribucion', decimalNumbers: true,
});

const chunks = (arr) => Array.from({ length: Math.ceil(arr.length / CHUNK) }, (_, i) => arr.slice(i * CHUNK, (i + 1) * CHUNK));

try {
  const [cx] = await db.query('SELECT id, nombre FROM complexes WHERE nombre = ? AND activo = 1', [a.complejo]);
  if (cx.length !== 1) throw new Error(`Complejo "${a.complejo}" no encontrado (o ambiguo)`);
  const complexId = cx[0].id;
  const [[user]] = a.usuario
    ? await db.query('SELECT id, nombre FROM users WHERE email = ? AND complex_id = ? AND activo = 1', [a.usuario, complexId])
    : await db.query(`SELECT id, nombre FROM users WHERE complex_id = ? AND rol = 'ADMIN_COMPLEJO' AND activo = 1 ORDER BY id LIMIT 1`, [complexId]);
  if (!user) throw new Error('No se encontró el usuario a quien atribuir los movimientos (--usuario)');

  const lockName = `stock_inicial:${complexId}`;
  const [[{ got }]] = await db.query('SELECT GET_LOCK(?, 0) AS got', [lockName]);
  if (!got) throw new Error('Ya hay una carga de stock inicial en curso para este complejo');

  await db.beginTransaction();
  try {
    // 1. Location: the given one or the staging one (created if missing)
    let loc;
    if (a.ubicacion) {
      [[loc]] = await db.query(
        `SELECT id, codigo, capacidad FROM storage_locations WHERE complex_id = ? AND codigo = ? AND deleted_at IS NULL AND activo = 1 AND estado_operativo = 'HABILITADA'`,
        [complexId, String(a.ubicacion).toUpperCase()]);
      if (!loc) throw new Error(`Ubicación ${a.ubicacion} inexistente o no habilitada`);
    } else {
      [[loc]] = await db.query(
        'SELECT id, codigo, capacidad FROM storage_locations WHERE complex_id = ? AND pasillo = ? AND modulo = ? AND nivel = ? AND posicion = ?',
        [complexId, STAGING.pasillo, STAGING.modulo, STAGING.nivel, STAGING.posicion]);
      if (loc && !rollback) await db.query('UPDATE storage_locations SET deleted_at = NULL, activo = 1 WHERE id = ?', [loc.id]);
      if (!loc && !rollback) {
        const [r] = await db.query(
          'INSERT INTO storage_locations (complex_id, pasillo, modulo, nivel, posicion, descripcion) VALUES (?,?,?,?,?,?)',
          [complexId, STAGING.pasillo, STAGING.modulo, STAGING.nivel, STAGING.posicion, STAGING.descripcion]);
        [[loc]] = await db.query('SELECT id, codigo, capacidad FROM storage_locations WHERE id = ?', [r.insertId]);
      }
    }

    // 2. Active products (rollback: those that have the initial batch)
    const [prods] = await db.query(
      rollback
        ? `SELECT p.id FROM products p JOIN inventory_batches b ON b.product_id = p.id AND b.numero_lote = ? WHERE p.complex_id = ?`
        : 'SELECT id FROM products WHERE complex_id = ? AND activo = 1',
      rollback ? [LOTE, complexId] : [complexId]);
    const ids = prods.map((p) => p.id);
    if (!ids.length || !loc) {
      await db.rollback();
      console.log(rollback ? 'No hay stock inicial para revertir.' : 'El complejo no tiene productos activos.');
      process.exit(0);
    }

    // 3. Initial batch per product (INSERT IGNORE: idempotent thanks to uq_batch_product_lote)
    if (!rollback) {
      for (const part of chunks(ids)) {
        await db.query('INSERT IGNORE INTO inventory_batches (product_id, numero_lote, stock_fisico) VALUES ?',
          [part.map((id) => [id, LOTE, 0])]);
      }
    }

    // 4. Current state per product (one set-based query, locked): total in the depot and the initial batch at the location
    const estado = new Map();
    for (const part of chunks(ids)) {
      const [rows] = await db.query(
        `SELECT p.id AS product_id, ini.id AS batch_id,
                COALESCE(tot.total, 0) AS total, COALESCE(blini.cantidad, 0) AS ini, COALESCE(blini.cantidad_reservada, 0) AS reservado
           FROM products p
           JOIN inventory_batches ini ON ini.product_id = p.id AND ini.numero_lote = ?
           LEFT JOIN batch_locations blini ON blini.batch_id = ini.id AND blini.location_id = ? AND blini.deleted_at IS NULL
           LEFT JOIN (SELECT b.product_id, SUM(bl.cantidad) AS total
                        FROM batch_locations bl JOIN inventory_batches b ON b.id = bl.batch_id JOIN storage_locations sl ON sl.id = bl.location_id
                       WHERE sl.complex_id = ? AND bl.deleted_at IS NULL AND sl.deleted_at IS NULL AND b.product_id IN (?)
                       GROUP BY b.product_id) tot ON tot.product_id = p.id
          WHERE p.id IN (?) FOR UPDATE`,
        [LOTE, loc.id, complexId, part, part]);
      rows.forEach((r) => estado.set(r.product_id, r));
    }

    // 5. Plan: new quantity of the initial batch
    const cambios = [];
    const omitidos = [];
    let sinCambios = 0;
    for (const r of estado.values()) {
      const nuevoIni = rollback ? r.reservado : r.ini + (objetivo - r.total);
      if (nuevoIni < r.reservado || nuevoIni < 0) { omitidos.push({ product_id: r.product_id, total: r.total }); continue; }
      if (nuevoIni === r.ini) { sinCambios++; continue; }
      cambios.push({ product_id: r.product_id, batch_id: r.batch_id, nuevo: nuevoIni, delta: nuevoIni - r.ini });
    }
    const suma = cambios.reduce((s, c) => s + c.delta, 0);
    if (loc.capacidad !== null && suma > 0) {
      const [[{ ocupado }]] = await db.query('SELECT COALESCE(SUM(cantidad), 0) AS ocupado FROM batch_locations WHERE location_id = ? AND deleted_at IS NULL', [loc.id]);
      if (ocupado + suma > loc.capacidad) throw new Error(`La ubicación ${loc.codigo} no tiene capacidad (${ocupado} + ${suma} > ${loc.capacidad})`);
    }

    // 6. Apply (multi-row, no N+1)
    for (const part of chunks(cambios)) {
      await db.query(
        `INSERT INTO batch_locations (batch_id, location_id, cantidad) VALUES ?
         ON DUPLICATE KEY UPDATE cantidad = VALUES(cantidad), deleted_at = NULL`,
        [part.map((c) => [c.batch_id, loc.id, c.nuevo])]);
      await db.query(
        `UPDATE inventory_batches b
           JOIN (SELECT batch_id, SUM(cantidad) AS s FROM batch_locations WHERE deleted_at IS NULL AND batch_id IN (?) GROUP BY batch_id) x ON x.batch_id = b.id
            SET b.stock_fisico = x.s`, [part.map((c) => c.batch_id)]);
      await recordMovements(db, { complexId, userId: user.id }, part.map((c) => ({
        tipo: 'AJUSTE', product_id: c.product_id, batch_id: c.batch_id, location_id: loc.id, cantidad: c.delta,
        observacion: rollback ? 'Reversión de stock inicial' : `Stock inicial: objetivo ${objetivo} en depósito`,
      })));
    }

    const resumen = {
      complejo: cx[0].nombre, ubicacion: loc.codigo, objetivo: rollback ? 'reversión' : objetivo, productos: ids.length,
      actualizados: cambios.length, sin_cambios: sinCambios, omitidos: omitidos.length, unidades_netas: suma,
    };
    await audit(db, { complexId, user: { id: user.id }, ip: null }, {
      entidad: 'stock_inicial', entidadId: complexId, accion: rollback ? 'STOCK_INICIAL_REVERSION' : 'STOCK_INICIAL', valorNuevo: resumen,
      detalle: { lote: LOTE, location_id: loc.id, usuario: user.nombre, omitidos: omitidos.slice(0, 200), dry_run: dryRun },
    });

    if (dryRun) { await db.rollback(); console.log('SIMULACIÓN (sin cambios):'); } else { await db.commit(); }
    console.table([resumen]);
    if (omitidos.length) console.log(`Omitidos (otros lotes ya superan el objetivo): ${omitidos.slice(0, 20).map((o) => `#${o.product_id}=${o.total}`).join(', ')}${omitidos.length > 20 ? '…' : ''}`);
    if (!dryRun) logEvent('info', rollback ? 'Reversión de stock inicial' : 'Carga de stock inicial', { user_id: user.id, deposito_id: complexId, ...resumen });
  } catch (e) {
    await db.rollback();
    throw e;
  } finally {
    await db.query('SELECT RELEASE_LOCK(?)', [lockName]);
  }
} catch (e) {
  console.error(`Error: ${e.message}`);
  process.exitCode = 1;
} finally {
  await db.end();
  process.exit(process.exitCode ?? 0); // the imported services may open the app pool
}
