import { HttpError } from '../utils/http.js';
import { applySearch } from '../utils/search.js';
import { resolvePriceTarget } from './productImport.js';

/**
 * Product master search for the Productos screen (server side: scales to large catalogs).
 *
 *   searchProducts(db, complexId, { q, provider_id, category_id, estado, page, limit })
 *     q            smart text search (name, SKU, brand; tokens in any order, ranked by relevance)
 *     provider_id  id of a provider of the complex, or 'none' = products without provider
 *     category_id  id of a category of the complex, or 'none' = products without category
 *     estado       'activo' | 'inactivo' | '' (all)
 *   → { items, total, page, pages, limit }
 *
 * Two steps: (1) COUNT + page of ids with the filters (index-friendly, no aggregations), (2) only for the ids of the
 * page: stock, next expiry, sale price, main image and providers. Selected columns only (no SELECT *).
 * Every filter is scoped to the complex: a provider/category of another complex simply never matches.
 */
export const MAX_LIMIT = 100;
const SEARCH_COLUMNS = ['p.nombre_producto', 'p.sku', 'p.marca'];

const parseRef = (v, label) => {
  if (v === undefined || v === null || v === '') return null;
  if (v === 'none') return 'none';
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, `${label} inválido`);
  return n;
};

export function parseSearch(q = {}) {
  const page = Math.max(1, Math.floor(Number(q.page)) || 1);
  const limit = Math.min(MAX_LIMIT, Math.max(1, Math.floor(Number(q.limit)) || 50));
  const estado = ['activo', 'inactivo'].includes(q.estado) ? q.estado : '';
  return { q: String(q.q || '').slice(0, 200), provider: parseRef(q.provider_id, 'Proveedor'), category: parseRef(q.category_id, 'Categoría'), estado, page, limit };
}

export async function searchProducts(db, complexId, raw) {
  const f = parseSearch(raw);
  const where = ['p.complex_id = ?'];
  const params = [complexId];
  if (f.estado) { where.push('p.activo = ?'); params.push(f.estado === 'activo' ? 1 : 0); }
  if (f.category === 'none') where.push('p.category_id IS NULL');
  else if (f.category) { where.push('p.category_id = ?'); params.push(f.category); }
  if (f.provider === 'none') {
    where.push('NOT EXISTS (SELECT 1 FROM product_providers pv WHERE pv.product_id = p.id)');
  } else if (f.provider) {
    // The provider must belong to the complex (joined through providers): never leaks other complexes
    where.push('EXISTS (SELECT 1 FROM product_providers pv JOIN providers pr ON pr.id = pv.provider_id WHERE pv.product_id = p.id AND pv.provider_id = ? AND pr.complex_id = ?)');
    params.push(f.provider, complexId);
  }
  const s = applySearch(where, params, f.q, SEARCH_COLUMNS);
  const whereSql = where.join(' AND ');

  const [[{ total }]] = await db.query(`SELECT COUNT(*) AS total FROM products p WHERE ${whereSql}`, params);
  const pages = Math.max(1, Math.ceil(total / f.limit));
  const page = Math.min(f.page, pages); // a page beyond the end (e.g. after a filter change) falls back to the last one
  const [rows] = await db.query(
    `SELECT p.id, p.sku, p.nombre_producto, p.marca, p.unidad_medida, p.costo_base, p.alicuota_iva, p.activo,
            p.category_id, c.nombre AS categoria, (c.deleted_at IS NOT NULL) AS categoria_eliminada
       FROM products p LEFT JOIN categories c ON c.id = p.category_id
      WHERE ${whereSql}
      ORDER BY ${s.orderBy}p.nombre_producto, p.id
      LIMIT ? OFFSET ?`,
    [...params, ...s.orderParams, f.limit, (page - 1) * f.limit]);
  if (!rows.length) return { items: [], total, page, pages, limit: f.limit };

  const ids = rows.map((r) => r.id);
  const target = await resolvePriceTarget(db, complexId, null);
  const [[stock], [prices], [imgs], [provs]] = await Promise.all([
    db.query(
      `SELECT product_id, SUM(stock_fisico) AS stock_total, MIN(CASE WHEN stock_fisico > 0 THEN fecha_vencimiento END) AS proximo_vencimiento
         FROM inventory_batches WHERE product_id IN (?) GROUP BY product_id`, [ids]),
    target.list ? db.query('SELECT product_id, precio FROM product_prices WHERE price_list_id = ? AND product_id IN (?)', [target.list.id, ids]) : [[]],
    db.query('SELECT product_id, archivo FROM product_images WHERE product_id IN (?) AND es_principal = 1 AND deleted_at IS NULL', [ids]),
    db.query(
      `SELECT pv.product_id, pr.id, pr.razon_social, pr.estado, (pr.deleted_at IS NOT NULL) AS eliminado
         FROM product_providers pv JOIN providers pr ON pr.id = pv.provider_id
        WHERE pv.product_id IN (?) AND pr.complex_id = ? ORDER BY pr.razon_social`, [ids, complexId]),
  ]);
  const by = (list) => new Map(list.map((r) => [r.product_id, r]));
  const S = by(stock); const P = by(prices); const I = by(imgs);
  const PV = new Map();
  for (const r of provs) { if (!PV.has(r.product_id)) PV.set(r.product_id, []); PV.get(r.product_id).push({ id: r.id, razon_social: r.razon_social, inactivo: r.estado !== 'ACTIVO' || Boolean(r.eliminado) }); }
  const items = rows.map((r) => ({
    ...r,
    categoria_eliminada: Boolean(Number(r.categoria_eliminada)),
    stock_total: Number(S.get(r.id)?.stock_total) || 0,
    proximo_vencimiento: S.get(r.id)?.proximo_vencimiento || null,
    precio_venta: P.get(r.id)?.precio ?? null,
    imagen: I.get(r.id) ? `/uploads/${complexId}/${I.get(r.id).archivo}_t.webp` : null,
    proveedores: PV.get(r.id) || [],
  }));
  return { items, total, page, pages, limit: f.limit };
}

/**
 * Options of the filters with the number of products of each one (only of this complex).
 * Inactive/deleted providers and deleted categories are listed (flagged) only while they still have products,
 * so nothing becomes unreachable; "Sin proveedor" / "Sin categoría" reach the orphan products.
 */
export async function productFilters(db, complexId) {
  const [[provs], [cats], [[counts]]] = await Promise.all([
    db.query(
      `SELECT pr.id, pr.razon_social, pr.estado, (pr.deleted_at IS NOT NULL) AS eliminado, COUNT(p.id) AS productos
         FROM providers pr
         LEFT JOIN product_providers pv ON pv.provider_id = pr.id
         LEFT JOIN products p ON p.id = pv.product_id AND p.complex_id = pr.complex_id
        WHERE pr.complex_id = ?
        GROUP BY pr.id
       HAVING (eliminado = 0 AND estado = 'ACTIVO') OR productos > 0
        ORDER BY pr.razon_social`, [complexId]),
    db.query(
      `SELECT c.id, c.nombre, (c.deleted_at IS NOT NULL) AS eliminada, COUNT(p.id) AS productos
         FROM categories c LEFT JOIN products p ON p.category_id = c.id AND p.complex_id = c.complex_id
        WHERE c.complex_id = ?
        GROUP BY c.id
       HAVING eliminada = 0 OR productos > 0
        ORDER BY c.nombre`, [complexId]),
    db.query(
      `SELECT COUNT(*) AS total, SUM(p.category_id IS NULL) AS sin_categoria,
              SUM(NOT EXISTS (SELECT 1 FROM product_providers pv WHERE pv.product_id = p.id)) AS sin_proveedor
         FROM products p WHERE p.complex_id = ?`, [complexId]),
  ]);
  return {
    total: Number(counts.total) || 0,
    sin_categoria: Number(counts.sin_categoria) || 0,
    sin_proveedor: Number(counts.sin_proveedor) || 0,
    proveedores: provs.map((p) => ({ id: p.id, razon_social: p.razon_social, inactivo: p.estado !== 'ACTIVO' || Boolean(Number(p.eliminado)), productos: Number(p.productos) })),
    categorias: cats.map((c) => ({ id: c.id, nombre: c.nombre, eliminada: Boolean(Number(c.eliminada)), productos: Number(c.productos) })),
  };
}
