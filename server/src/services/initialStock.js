import { HttpError } from '../utils/http.js';
import { addToDepot, recordMovements } from './stock.js';

/**
 * Initial stock of a product created from the Productos screen. Same WMS model and conventions as the official
 * initial-stock load (db/scripts/stock-inicial.js) — no direct stock edits:
 *   - batch "STOCK-INICIAL" of the product (inventory_batches, no reception: there is no provider delivery note);
 *   - addToDepot: validates the location (same complex, HABILITADA, capacity) and adds the quantity to
 *     batch_locations + inventory_batches.stock_fisico;
 *   - an AJUSTE stock movement (user, product, batch, location, quantity) with the note "Alta inicial de producto".
 * Runs inside the caller's transaction (the product creation): either everything is saved or nothing.
 */
export const INITIAL_BATCH = 'STOCK-INICIAL';
export const INITIAL_NOTE = 'Alta inicial de producto';
export const MAX_INITIAL_STOCK = 1_000_000;

/** Validates the raw input. Returns 0 (no initial stock) or a positive integer. */
export function parseInitialStock(raw) {
  if (raw === undefined || raw === null || raw === '') return 0;
  const n = Number(raw);
  // stock is counted in whole units in the whole system (batch_locations.cantidad, stock_movements.cantidad)
  if (!Number.isInteger(n) || n < 0) throw new HttpError(400, 'Stock inicial inválido: debe ser un número entero mayor o igual a 0');
  if (n > MAX_INITIAL_STOCK) throw new HttpError(400, `Stock inicial fuera de rango (máximo ${MAX_INITIAL_STOCK.toLocaleString('es-AR')})`);
  return n;
}

export async function registerInitialStock(conn, { complexId, userId }, { productId, cantidad, locationId }) {
  if (!(cantidad > 0)) return null;
  if (!locationId) throw new HttpError(400, 'Seleccione la ubicación inicial para el stock');
  const [ins] = await conn.query(
    `INSERT INTO inventory_batches (product_id, numero_lote, stock_fisico) VALUES (?,?,0)
     ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id)`, [productId, INITIAL_BATCH]);
  const batchId = ins.insertId;
  await addToDepot(conn, { complexId, batchId, locationId: Number(locationId), cantidad });
  await recordMovements(conn, { complexId, userId }, [{
    tipo: 'AJUSTE', product_id: productId, batch_id: batchId, location_id: Number(locationId), cantidad, observacion: INITIAL_NOTE,
  }]);
  const [[loc]] = await conn.query('SELECT codigo FROM storage_locations WHERE id = ?', [locationId]);
  return { batch_id: batchId, location_id: Number(locationId), ubicacion: loc.codigo, cantidad };
}
