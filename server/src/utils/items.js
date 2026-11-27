import { HttpError } from './http.js';

/**
 * Normaliza y valida líneas { product_id, cantidad }: enteros > 0, sin repetidos y productos activos del complejo
 * (una sola consulta). Compartido por transferencias y ventas.
 * @returns {Promise<Array<{product_id:number, cantidad:number}>>}
 */
export async function validateItems(conn, complexId, rawItems, { label = 'producto' } = {}) {
  if (!Array.isArray(rawItems) || !rawItems.length) throw new HttpError(400, `Debe incluir al menos un ${label}`);
  const items = rawItems.map((i) => ({ product_id: Number(i.product_id), cantidad: Number(i.cantidad) }));
  if (items.some((i) => !Number.isInteger(i.product_id) || i.product_id <= 0)) throw new HttpError(400, 'Producto inválido');
  if (items.some((i) => !Number.isInteger(i.cantidad) || i.cantidad <= 0)) throw new HttpError(400, 'Las cantidades deben ser enteros positivos');
  if (new Set(items.map((i) => i.product_id)).size !== items.length) throw new HttpError(400, 'Producto repetido');
  const [rows] = await conn.query('SELECT id FROM products WHERE id IN (?) AND complex_id = ? AND activo = 1',
    [items.map((i) => i.product_id), complexId]);
  if (rows.length !== items.length) throw new HttpError(422, 'Hay productos inexistentes o inactivos');
  return items;
}

export const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
