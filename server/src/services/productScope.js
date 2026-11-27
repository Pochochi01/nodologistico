import { HttpError } from '../utils/http.js';

/**
 * Product visibility per point of sale (migration 010).
 *
 * Rule: a PUNTO_VENTA user only sees and operates on the products assigned to its PV
 * (pos_stock.asignado = 1). Depot roles (SUPER_ADMIN, ADMIN_COMPLEJO, OPERARIO) see the whole complex;
 * when they work ON a specific PV (POS register, PV stock), the same assignment applies to the sale.
 *
 * Single source of truth: every query uses assignedFilter() / ASSIGNED_JOIN and every write uses
 * assertAssigned(), so the rule never depends on the frontend.
 */

/** PV that restricts the user's visibility (null = no restriction: depot roles). */
export const scopedPosId = (user) => (user?.rol === 'PUNTO_VENTA' ? user.point_of_sale_id : null);

/**
 * SQL condition "product <alias> assigned to PV ?". Use: WHERE ... AND ${assignedFilter('p')}  params: [posId]
 * Uses the (point_of_sale_id, asignado, product_id) index → indexed lookup per product.
 */
export const assignedFilter = (alias = 'p') =>
  `EXISTS (SELECT 1 FROM pos_stock pa WHERE pa.point_of_sale_id = ? AND pa.asignado = 1 AND pa.product_id = ${alias}.id)`;

/** Of the given ids, returns the ones NOT assigned to the PV (or not belonging to the complex). */
export async function unassignedIds(db, { posId, complexId, productIds }) {
  const ids = [...new Set(productIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (!ids.length) return [];
  const [rows] = await db.query(
    `SELECT p.id FROM products p JOIN pos_stock pa ON pa.product_id = p.id AND pa.point_of_sale_id = ? AND pa.asignado = 1
      WHERE p.complex_id = ? AND p.id IN (?)`, [posId, complexId, ids]);
  const ok = new Set(rows.map((r) => r.id));
  return ids.filter((id) => !ok.has(id));
}

/** Throws 403 if any product is not assigned to the PV. */
export async function assertAssigned(db, { posId, complexId, productIds }) {
  const missing = await unassignedIds(db, { posId, complexId, productIds });
  if (missing.length) throw Object.assign(new HttpError(403, 'Producto no asignado a este punto de venta'), { productIds: missing });
}

/**
 * Assigns products to a PV (creates the pos_stock row with stock 0 or reactivates it). Idempotent.
 * Returns how many changed (new + reactivated).
 */
export async function assignProducts(conn, { posId, productIds }) {
  const ids = [...new Set(productIds.map(Number))];
  if (!ids.length) return 0;
  const [[{ antes }]] = await conn.query(
    'SELECT COUNT(*) AS antes FROM pos_stock WHERE point_of_sale_id = ? AND asignado = 1 AND product_id IN (?)', [posId, ids]);
  await conn.query(
    `INSERT INTO pos_stock (point_of_sale_id, product_id, stock_actual, asignado) VALUES ?
     ON DUPLICATE KEY UPDATE asignado = 1`, [ids.map((id) => [posId, id, 0, 1])]);
  return ids.length - antes;
}

/**
 * Unassigns products. Products with stock at the PV cannot be unassigned (they would stay invisible
 * but with stock): they are returned as `conStock` so the caller can report them.
 */
export async function unassignProducts(conn, { posId, productIds }) {
  const ids = [...new Set(productIds.map(Number))];
  if (!ids.length) return { quitados: 0, conStock: [] };
  const [conStock] = await conn.query(
    'SELECT product_id FROM pos_stock WHERE point_of_sale_id = ? AND product_id IN (?) AND stock_actual > 0', [posId, ids]);
  const [r] = await conn.query(
    'UPDATE pos_stock SET asignado = 0 WHERE point_of_sale_id = ? AND product_id IN (?) AND stock_actual = 0 AND asignado = 1', [posId, ids]);
  return { quitados: r.affectedRows, conStock: conStock.map((x) => x.product_id) };
}
