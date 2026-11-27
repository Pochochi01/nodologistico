import { pool, query } from '../config/db.js';
import { HttpError } from '../utils/http.js';
import { EFFECTIVE_PRICES_SQL } from '../services/pricing.js';
import { imageUrls } from '../services/media.js';
import { applySearch } from '../utils/search.js';
import { listImages } from '../services/productImages.js';

/**
 * "Nuestros productos": e-commerce catalog of the products ASSIGNED to a point of sale.
 * Price = the PV channel's (MINORISTA if it has none), the same one the POS charges. Stock = PV stock.
 * Paginated in the server (it does not send the whole catalog to the phone) with token search and combinable filters.
 */

const STOCK_FILTERS = {
  con: 'ps.stock_actual > 0',
  sin: 'ps.stock_actual = 0',
  bajo: 'ps.stock_minimo IS NOT NULL AND ps.stock_actual < ps.stock_minimo',
};

/** PV and its price channel (PUNTO_VENTA: only its own). */
async function resolvePos(req) {
  const id = Number(req.params.id);
  if (req.user.rol === 'PUNTO_VENTA' && id !== req.user.point_of_sale_id) throw new HttpError(404, 'Punto de venta no encontrado');
  const [pos] = await query(
    `SELECT pos.id, pos.nombre, pos.codigo,
            COALESCE(pos.sales_channel_id, (SELECT id FROM sales_channels WHERE complex_id = pos.complex_id AND codigo = 'MINORISTA')) AS channel_id
       FROM points_of_sale pos WHERE pos.id = ? AND pos.complex_id = ?`, [id, req.complexId]);
  if (!pos) throw new HttpError(404, 'Punto de venta no encontrado');
  return pos;
}

/**
 * GET /points-of-sale/:id/catalog?q=&category_id=&marca=&stock=con|sin|bajo&page=1&limit=24
 * → { items, total, page, pages, facets: { categorias, marcas } }  (facets over ALL the PV's assigned products)
 */
export async function list(req, res) {
  const pos = await resolvePos(req);
  const q = req.query;
  const limit = Math.min(Math.max(Math.floor(Number(q.limit)) || 24, 6), 60);
  const page = Math.max(Math.floor(Number(q.page)) || 1, 1);
  const where = ['p.complex_id = ?', 'p.activo = 1'];
  const params = [req.complexId];
  if (q.category_id) { where.push('p.category_id = ?'); params.push(Number(q.category_id)); }
  if (q.marca) { where.push('p.marca = ?'); params.push(String(q.marca).slice(0, 80)); }
  if (STOCK_FILTERS[q.stock]) where.push(STOCK_FILTERS[q.stock]);
  const s = applySearch(where, params, q.q, ['p.nombre_producto', 'p.sku', 'p.descripcion', 'p.marca']);
  const from = `FROM products p
       JOIN pos_stock ps ON ps.product_id = p.id AND ps.point_of_sale_id = ? AND ps.asignado = 1
       LEFT JOIN categories c ON c.id = p.category_id
      WHERE ${where.join(' AND ')}`;
  const [[{ total }]] = await pool.query(`SELECT COUNT(*) AS total ${from}`, [pos.id, ...params]);
  const [rows] = await pool.query(
    `SELECT p.id, p.sku, p.nombre_producto, p.unidad_medida, p.marca, p.descripcion, c.nombre AS categoria, p.category_id,
            ps.stock_actual AS stock, ps.stock_minimo, pr.precio, img.archivo AS imagen, COALESCE(ic.n, 0) AS imagenes
       ${from.replace('LEFT JOIN categories c ON c.id = p.category_id', `LEFT JOIN categories c ON c.id = p.category_id
       LEFT JOIN (${EFFECTIVE_PRICES_SQL}) pr ON pr.product_id = p.id
       LEFT JOIN product_images img ON img.product_id = p.id AND img.es_principal = 1 AND img.deleted_at IS NULL
       LEFT JOIN (SELECT product_id, COUNT(*) AS n FROM product_images WHERE deleted_at IS NULL GROUP BY product_id) ic ON ic.product_id = p.id`)}
      ORDER BY ${s.orderBy}p.nombre_producto LIMIT ${limit} OFFSET ${(page - 1) * limit}`,
    [pos.id, pos.channel_id, req.complexId, ...params, ...s.orderParams]);
  // Facets for the filters: over all the PV's assigned products (they do not depend on the current page)
  const [[categorias], [marcas]] = await Promise.all([
    pool.query(
      `SELECT c.id, c.nombre, COUNT(*) AS n FROM products p JOIN pos_stock ps ON ps.product_id = p.id AND ps.point_of_sale_id = ? AND ps.asignado = 1
         JOIN categories c ON c.id = p.category_id WHERE p.complex_id = ? AND p.activo = 1 GROUP BY c.id ORDER BY c.nombre`, [pos.id, req.complexId]),
    pool.query(
      `SELECT p.marca, COUNT(*) AS n FROM products p JOIN pos_stock ps ON ps.product_id = p.id AND ps.point_of_sale_id = ? AND ps.asignado = 1
        WHERE p.complex_id = ? AND p.activo = 1 AND p.marca IS NOT NULL GROUP BY p.marca ORDER BY p.marca`, [pos.id, req.complexId]),
  ]);
  res.json({
    items: rows.map(({ imagen, ...r }) => ({ ...r, imagen: imageUrls(req.complexId, imagen) })),
    total, page, pages: Math.max(1, Math.ceil(total / limit)), limit,
    facets: { categorias, marcas },
  });
}

/** GET /points-of-sale/:id/catalog/:productId — full detail with gallery (only an assigned product). */
export async function detail(req, res) {
  const pos = await resolvePos(req);
  const [p] = await query(
    `SELECT p.id, p.sku, p.nombre_producto, p.unidad_medida, p.marca, p.descripcion, p.observaciones, c.nombre AS categoria,
            ps.stock_actual AS stock, ps.stock_minimo, pr.precio
       FROM products p
       JOIN pos_stock ps ON ps.product_id = p.id AND ps.point_of_sale_id = ? AND ps.asignado = 1
       LEFT JOIN categories c ON c.id = p.category_id
       LEFT JOIN (${EFFECTIVE_PRICES_SQL}) pr ON pr.product_id = p.id
      WHERE p.id = ? AND p.complex_id = ? AND p.activo = 1`,
    [pos.id, pos.channel_id, req.complexId, Number(req.params.productId), req.complexId]);
  if (!p) throw new HttpError(404, 'Producto no encontrado en este punto de venta');
  res.json({ ...p, imagenes: await listImages(pool, req.complexId, p.id) });
}
