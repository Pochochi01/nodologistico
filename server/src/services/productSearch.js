import { HttpError } from '../utils/http.js';
import { applySearch, buildSearch } from '../utils/search.js';
import { resolvePriceTarget } from './productImport.js';

/**
 * Product master search for the Productos screen with DEPENDENT (faceted) filters, resolved on the server.
 *
 * Filters (all optional, combinable, in any order):
 *   q            smart text search (name, SKU, brand; tokens in any order, ranked by relevance)
 *   product_id   one specific article ("Artículo" selector)
 *   provider_id  provider of the complex, or 'none' = products without provider
 *   category_id  category of the complex, or 'none' = products without category
 *   estado       'activo' | 'inactivo' | '' (all)
 *   stock        'con' | 'sin' | '' (all) — depot stock (Σ inventory_batches.stock_fisico > 0 or not); index ix_batch_fefo
 *
 * ONE condition builder (buildWhere) is shared by the grid, the filter options and the article suggestions, so the
 * three always agree. Faceting rule (as in marketplaces / ERP): the options of a filter are counted applying every
 * OTHER filter but not itself → choosing a provider narrows categories and articles, and the provider list still
 * shows the alternatives compatible with the rest. An option with 0 products is not offered (except the one already
 * selected, so the selection is never lost). Every query is scoped to the complex.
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

export function parseFilters(q = {}) {
  const product = parseRef(q.product_id, 'Artículo');
  if (product === 'none') throw new HttpError(400, 'Artículo inválido');
  return {
    q: String(q.q || '').slice(0, 200),
    product,
    provider: parseRef(q.provider_id, 'Proveedor'),
    category: parseRef(q.category_id, 'Categoría'),
    estado: ['activo', 'inactivo'].includes(q.estado) ? q.estado : '',
    stock: ['con', 'sin'].includes(q.stock) ? q.stock : '',
  };
}

/**
 * WHERE for products `p` of the complex with every filter except the ones in `skip` (faceting).
 * Returns { sql, params, search } — `search` carries the relevance ORDER BY when the text filter applies.
 */
function buildWhere(complexId, f, skip = []) {
  const where = ['p.complex_id = ?'];
  const params = [complexId];
  const on = (k) => !skip.includes(k);
  if (on('estado') && f.estado) { where.push('p.activo = ?'); params.push(f.estado === 'activo' ? 1 : 0); }
  if (on('stock') && f.stock) {
    where.push(`${f.stock === 'sin' ? 'NOT ' : ''}EXISTS (SELECT 1 FROM inventory_batches b0 WHERE b0.product_id = p.id AND b0.stock_fisico > 0)`);
  }
  if (on('product') && f.product) { where.push('p.id = ?'); params.push(f.product); }
  if (on('category')) {
    if (f.category === 'none') where.push('p.category_id IS NULL');
    else if (f.category) { where.push('p.category_id = ?'); params.push(f.category); }
  }
  if (on('provider')) {
    if (f.provider === 'none') where.push('NOT EXISTS (SELECT 1 FROM product_providers pv0 WHERE pv0.product_id = p.id)');
    else if (f.provider) {
      // The provider must belong to the complex (joined through providers): never leaks other complexes
      where.push('EXISTS (SELECT 1 FROM product_providers pv0 JOIN providers pr0 ON pr0.id = pv0.provider_id WHERE pv0.product_id = p.id AND pv0.provider_id = ? AND pr0.complex_id = ?)');
      params.push(f.provider, complexId);
    }
  }
  const search = on('q') ? applySearch(where, params, f.q, SEARCH_COLUMNS) : { orderBy: '', orderParams: [] };
  return { sql: where.join(' AND '), params, search };
}

/** Grid: page of products with the filters → { items, total, page, pages, limit }. */
export async function searchProducts(db, complexId, raw) {
  const f = parseFilters(raw);
  const page0 = Math.max(1, Math.floor(Number(raw.page)) || 1);
  const limit = Math.min(MAX_LIMIT, Math.max(1, Math.floor(Number(raw.limit)) || 50));
  const w = buildWhere(complexId, f);

  // Step 1: count + ids of the page (index-friendly, no aggregations)
  const [[{ total }]] = await db.query(`SELECT COUNT(*) AS total FROM products p WHERE ${w.sql}`, w.params);
  const pages = Math.max(1, Math.ceil(total / limit));
  const page = Math.min(page0, pages); // a page beyond the end (e.g. after a filter change) falls back to the last one
  const [rows] = await db.query(
    `SELECT p.id, p.sku, p.nombre_producto, p.marca, p.unidad_medida, p.costo_base, p.alicuota_iva, p.activo,
            p.category_id, c.nombre AS categoria, (c.deleted_at IS NOT NULL) AS categoria_eliminada
       FROM products p LEFT JOIN categories c ON c.id = p.category_id
      WHERE ${w.sql}
      ORDER BY ${w.search.orderBy}p.nombre_producto, p.id
      LIMIT ? OFFSET ?`,
    [...w.params, ...w.search.orderParams, limit, (page - 1) * limit]);
  if (!rows.length) return { items: [], total, page, pages, limit };

  // Step 2: details only for the ids of the page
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
  for (const r of provs) {
    if (!PV.has(r.product_id)) PV.set(r.product_id, []);
    PV.get(r.product_id).push({ id: r.id, razon_social: r.razon_social, inactivo: r.estado !== 'ACTIVO' || Boolean(Number(r.eliminado)) });
  }
  const items = rows.map((r) => ({
    ...r,
    categoria_eliminada: Boolean(Number(r.categoria_eliminada)),
    stock_total: Number(S.get(r.id)?.stock_total) || 0,
    proximo_vencimiento: S.get(r.id)?.proximo_vencimiento || null,
    precio_venta: P.get(r.id)?.precio ?? null,
    imagen: I.get(r.id) ? `/uploads/${complexId}/${I.get(r.id).archivo}_t.webp` : null,
    proveedores: PV.get(r.id) || [],
  }));
  return { items, total, page, pages, limit };
}

/**
 * Dependent filter options with the number of products of each one, given the current selection.
 *   proveedores  counted with every filter except the provider   (+ sin_proveedor)
 *   categorias   counted with every filter except the category   (+ sin_categoria)
 *   articulo     data of the selected article (to show it without loading the grid)
 *   total        products matching ALL the filters
 * Inactive providers / deleted categories are flagged; options with 0 products are omitted unless selected.
 */
export async function productFilters(db, complexId, raw = {}) {
  const f = parseFilters(raw);
  const wProv = buildWhere(complexId, f, ['provider']);
  const wCat = buildWhere(complexId, f, ['category']);
  const wAll = buildWhere(complexId, f);
  const wStock = buildWhere(complexId, f, ['stock']);
  const [[[stockCounts]], [provs], [[provNone]], [cats], [[catNone]], [[all]], [art]] = await Promise.all([
    db.query(
      `SELECT COUNT(*) AS total, COALESCE(SUM(EXISTS (SELECT 1 FROM inventory_batches b1 WHERE b1.product_id = p.id AND b1.stock_fisico > 0)), 0) AS con
         FROM products p WHERE ${wStock.sql}`, wStock.params),
    db.query(
      `SELECT pr.id, pr.razon_social, pr.estado, (pr.deleted_at IS NOT NULL) AS eliminado, COUNT(*) AS productos
         FROM products p
         JOIN product_providers pv ON pv.product_id = p.id
         JOIN providers pr ON pr.id = pv.provider_id AND pr.complex_id = p.complex_id
        WHERE ${wProv.sql}
        GROUP BY pr.id ORDER BY pr.razon_social`, wProv.params),
    db.query(`SELECT COUNT(*) AS n FROM products p WHERE ${wProv.sql} AND NOT EXISTS (SELECT 1 FROM product_providers pvx WHERE pvx.product_id = p.id)`, wProv.params),
    db.query(
      `SELECT c.id, c.nombre, (c.deleted_at IS NOT NULL) AS eliminada, COUNT(*) AS productos
         FROM products p JOIN categories c ON c.id = p.category_id AND c.complex_id = p.complex_id
        WHERE ${wCat.sql}
        GROUP BY c.id ORDER BY c.nombre`, wCat.params),
    db.query(`SELECT COUNT(*) AS n FROM products p WHERE ${wCat.sql} AND p.category_id IS NULL`, wCat.params),
    db.query(`SELECT COUNT(*) AS n FROM products p WHERE ${wAll.sql}`, wAll.params),
    f.product ? db.query('SELECT id, sku, nombre_producto FROM products WHERE id = ? AND complex_id = ?', [f.product, complexId]) : [[]],
  ]);
  const proveedores = provs.map((p) => ({ id: p.id, razon_social: p.razon_social, inactivo: p.estado !== 'ACTIVO' || Boolean(Number(p.eliminado)), productos: Number(p.productos) }));
  const categorias = cats.map((c) => ({ id: c.id, nombre: c.nombre, eliminada: Boolean(Number(c.eliminada)), productos: Number(c.productos) }));
  // Keep the current selection visible even when the other filters leave it with 0 products
  const [missingProv, missingCat] = await Promise.all([
    typeof f.provider === 'number' && !proveedores.some((p) => p.id === f.provider)
      ? db.query("SELECT id, razon_social, estado, (deleted_at IS NOT NULL) AS eliminado FROM providers WHERE id = ? AND complex_id = ?", [f.provider, complexId]) : [[]],
    typeof f.category === 'number' && !categorias.some((c) => c.id === f.category)
      ? db.query('SELECT id, nombre, (deleted_at IS NOT NULL) AS eliminada FROM categories WHERE id = ? AND complex_id = ?', [f.category, complexId]) : [[]],
  ]);
  for (const p of missingProv[0]) proveedores.push({ id: p.id, razon_social: p.razon_social, inactivo: p.estado !== 'ACTIVO' || Boolean(Number(p.eliminado)), productos: 0 });
  for (const c of missingCat[0]) categorias.push({ id: c.id, nombre: c.nombre, eliminada: Boolean(Number(c.eliminada)), productos: 0 });
  return {
    total: Number(all.n) || 0,
    sin_proveedor: Number(provNone.n) || 0,
    sin_categoria: Number(catNone.n) || 0,
    stock: { con: Number(stockCounts.con) || 0, sin: (Number(stockCounts.total) || 0) - (Number(stockCounts.con) || 0) },
    proveedores, categorias,
    articulo: art[0] ? { id: art[0].id, sku: art[0].sku, nombre_producto: art[0].nombre_producto } : null,
  };
}

/**
 * Article suggestions for the "Artículo" selector: products matching the text AND the other filters
 * (provider, category, state; never the article itself). Lightweight: id, sku, name, brand only.
 */
export async function suggestProducts(db, complexId, raw = {}) {
  const f = parseFilters(raw);
  if (!buildSearch(f.q, SEARCH_COLUMNS).active) return [];
  const limit = Math.min(20, Math.max(1, Math.floor(Number(raw.limit)) || 8));
  const w = buildWhere(complexId, f, ['product']);
  const [rows] = await db.query(
    `SELECT p.id, p.sku, p.nombre_producto, p.marca, p.activo FROM products p
      WHERE ${w.sql} ORDER BY ${w.search.orderBy}p.nombre_producto, p.id LIMIT ?`,
    [...w.params, ...w.search.orderParams, limit]);
  return rows;
}
