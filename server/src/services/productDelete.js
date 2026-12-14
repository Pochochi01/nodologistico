import { pool, withTransaction } from '../config/db.js';
import { HttpError } from '../utils/http.js';
import { audit } from './audit.js';
import { invalidate } from './cache.js';
import { deleteImageFiles } from './media.js';

/**
 * Permanent deletion of a product — only when it has NO history anywhere.
 *
 * Every table that references products(id) has a foreign key (checked against information_schema). They fall in
 * two groups:
 *
 *  HISTORY → blocks the deletion (records are never deleted; the product can only be deactivated):
 *    inventory_batches        stock and lots (receptions / purchases)
 *    stock_movements          stock movements
 *    sale_items               POS sales
 *    order_items              customer orders
 *    transfer_items           transfers and replenishment to points of sale
 *    product_return_items     returns (reingresos)
 *    pos_control_items        operational control / stock audits of points of sale
 *    catalog_request_items    requests received from the public catalog
 *    location_replenishment_tasks  depot replenishment tasks
 *    pos_stock with stock ≠ 0 stock still present in a point of sale
 *
 *  CONFIGURATION of the product itself → deleted with it (no history value):
 *    product_prices, product_providers, volume_discounts, pos_stock with stock 0   (ON DELETE CASCADE)
 *    product_images            rows deleted here, files deleted from disk after the commit
 *    storage_locations.product_id  dedicated slot → released (set NULL), the location itself is kept
 *
 * audit_log rows of the product (creation, edits, prices) are kept on purpose: they are history without a
 * foreign key, and the deletion adds its own entry with a snapshot of the product.
 */
const HISTORY = [
  ['stock', 'Stock y lotes', 'SELECT COUNT(*) FROM inventory_batches WHERE product_id = ?'],
  ['movimientos', 'Movimientos de stock', 'SELECT COUNT(*) FROM stock_movements WHERE product_id = ?'],
  ['ventas', 'Ventas', 'SELECT COUNT(*) FROM sale_items WHERE product_id = ?'],
  ['pedidos', 'Pedidos', 'SELECT COUNT(*) FROM order_items WHERE product_id = ?'],
  ['transferencias', 'Transferencias', 'SELECT COUNT(*) FROM transfer_items WHERE product_id = ?'],
  ['reingresos', 'Reingresos', 'SELECT COUNT(*) FROM product_return_items WHERE product_id = ?'],
  ['control', 'Control operativo (auditorías de stock)', 'SELECT COUNT(*) FROM pos_control_items WHERE product_id = ?'],
  ['solicitudes', 'Solicitudes del catálogo', 'SELECT COUNT(*) FROM catalog_request_items WHERE product_id = ?'],
  ['reposicion', 'Tareas de reposición', 'SELECT COUNT(*) FROM location_replenishment_tasks WHERE product_id = ?'],
  ['stock_pv', 'Stock en puntos de venta', 'SELECT COUNT(*) FROM pos_stock WHERE product_id = ? AND stock_actual <> 0'],
];
export const HAS_HISTORY_MSG = 'No es posible eliminar este producto porque posee información histórica asociada.';

/** History references of a product (one round trip). Returns [{ clave, modulo, cantidad }] with cantidad > 0. */
export async function historyOf(db, productId) {
  const sql = `SELECT ${HISTORY.map(([k, , q]) => `(${q}) AS \`${k}\``).join(', ')}`;
  const [[row]] = await db.query(sql, HISTORY.map(() => productId));
  return HISTORY.filter(([k]) => Number(row[k]) > 0).map(([k, modulo]) => ({ clave: k, modulo, cantidad: Number(row[k]) }));
}

async function findProduct(db, complexId, id, lock = false) {
  const [[p]] = await db.query(
    `SELECT p.*, c.nombre AS categoria FROM products p LEFT JOIN categories c ON c.id = p.category_id
      WHERE p.id = ? AND p.complex_id = ? ${lock ? 'FOR UPDATE' : ''}`, [id, complexId]);
  if (!p) throw new HttpError(404, 'Producto no encontrado');
  return p;
}

/** GET /products/:id/delete-check — lets the screen say up front whether the product can be deleted. */
export async function deleteCheck(complexId, id) {
  const p = await findProduct(pool, complexId, id);
  const referencias = await historyOf(pool, p.id);
  return { id: p.id, sku: p.sku, nombre: p.nombre_producto, activo: Boolean(p.activo), eliminable: !referencias.length, referencias };
}

/**
 * Deletes the product. Everything is re-checked inside the transaction with the product row locked (FOR UPDATE):
 * a sale, order or movement inserted concurrently needs that row (FK check), so it waits or is seen here.
 */
export async function deleteProduct(req, id) {
  const complexId = req.complexId;
  const { snapshot, archivos } = await withTransaction(async (conn) => {
    const p = await findProduct(conn, complexId, id, true);
    const referencias = await historyOf(conn, p.id);
    if (referencias.length) {
      const e = new HttpError(409, HAS_HISTORY_MSG);
      e.details = { code: 'PRODUCT_HAS_HISTORY', referencias, activo: Boolean(p.activo) };
      throw e;
    }
    const [[prices], [provs], [imgs], [slots], [pvs]] = await Promise.all([
      conn.query(`SELECT pl.nombre AS lista, pp.precio FROM product_prices pp JOIN price_lists pl ON pl.id = pp.price_list_id WHERE pp.product_id = ?`, [p.id]),
      conn.query(`SELECT v.razon_social FROM product_providers pp JOIN providers v ON v.id = pp.provider_id WHERE pp.product_id = ?`, [p.id]),
      conn.query('SELECT archivo FROM product_images WHERE product_id = ?', [p.id]),
      conn.query('SELECT id, codigo FROM storage_locations WHERE product_id = ?', [p.id]),
      conn.query('SELECT COUNT(*) AS n FROM pos_stock WHERE product_id = ?', [p.id]),
    ]);
    const snap = {
      sku: p.sku, nombre: p.nombre_producto, descripcion: p.descripcion, marca: p.marca, categoria: p.categoria,
      costo_base: p.costo_base, alicuota_iva: p.alicuota_iva, utilidad: p.utilidad, unidad_medida: p.unidad_medida, activo: Boolean(p.activo),
      precios: prices.map((x) => ({ lista: x.lista, precio: x.precio })), proveedores: provs.map((x) => x.razon_social),
      imagenes: imgs.length, ubicaciones_liberadas: slots.map((s) => s.codigo), puntos_venta_asignados: Number(pvs[0].n),
    };
    await conn.query('DELETE FROM product_images WHERE product_id = ?', [p.id]);
    if (slots.length) await conn.query('UPDATE storage_locations SET product_id = NULL WHERE product_id = ?', [p.id]);
    // product_prices, product_providers, volume_discounts and pos_stock (stock 0) go by ON DELETE CASCADE
    await conn.query('DELETE FROM products WHERE id = ? AND complex_id = ?', [p.id, complexId]);
    await audit(conn, req, { entidad: 'product', entidadId: p.id, accion: 'ELIMINACION_DEFINITIVA', valorAnterior: snap,
      detalle: { sku: p.sku, nombre: p.nombre_producto } });
    return { snapshot: snap, archivos: imgs.map((i) => i.archivo) };
  });
  // files after the commit: if the commit had failed nothing would be lost (media.js never throws here)
  for (const a of archivos) await deleteImageFiles(complexId, a);
  invalidate(`complex:${complexId}:`);
  return { id: Number(id), sku: snapshot.sku, nombre: snapshot.nombre };
}
