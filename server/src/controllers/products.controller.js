import { pool, query, withTransaction } from '../config/db.js';
import { invalidate } from '../services/cache.js';
import { audit, auditChange } from '../services/audit.js';
import { HttpError, requireFields } from '../utils/http.js';
import { cleanText } from '../utils/text.js';
import { createBaseList, resolvePriceTarget } from '../services/productImport.js';
import { MAX_IMAGES_PER_PRODUCT } from '../services/media.js';
import * as images from '../services/productImages.js';
import { productFilters, searchProducts, suggestProducts } from '../services/productSearch.js';

/** VAT rates allowed by the schema (ck_products_iva). */
const IVAS = [0, 2.5, 5, 10.5, 21, 27];

/**
 * List of the product master: physical stock, next expiry, sale price (current list of the
 * MINORISTA channel, the same one used by the POS and the CSV import) and main image (thumbnail).
 */
export async function list(req, res) {
  const target = await resolvePriceTarget(pool, req.complexId, null);
  res.json(await query(
    `SELECT p.*,
            COALESCE(st.stock_total, 0) AS stock_total, st.proximo_vencimiento,
            pp.precio AS precio_venta, img.archivo AS imagen_archivo
       FROM products p
       LEFT JOIN (SELECT product_id, SUM(stock_fisico) AS stock_total,
                         MIN(CASE WHEN stock_fisico > 0 THEN fecha_vencimiento END) AS proximo_vencimiento
                    FROM inventory_batches GROUP BY product_id) st ON st.product_id = p.id
       LEFT JOIN product_prices pp ON pp.product_id = p.id AND pp.price_list_id = ?
       LEFT JOIN product_images img ON img.product_id = p.id AND img.es_principal = 1 AND img.deleted_at IS NULL
      WHERE p.complex_id = ?
      ORDER BY p.nombre_producto`,
    [target.list?.id ?? 0, req.complexId],
  ).then((rows) => rows.map(({ imagen_archivo: a, ...r }) => ({ ...r, imagen: a ? `/uploads/${req.complexId}/${a}_t.webp` : null }))));
}

/** GET /products/search — Productos screen: filters (text, provider, category, state) + pagination on the server. */
export async function search(req, res) {
  res.json(await searchProducts(pool, req.complexId, req.query));
}

/**
 * GET /products/filters?q&product_id&provider_id&category_id&estado — DEPENDENT options: providers and categories
 * compatible with the other selected filters, with their product counts (this complex only).
 */
export async function filters(req, res) {
  res.set('Cache-Control', 'no-store');
  res.json(await productFilters(pool, req.complexId, req.query));
}

/** GET /products/suggest?q&provider_id&category_id&estado — article suggestions compatible with the other filters. */
export async function suggest(req, res) {
  res.json(await suggestProducts(pool, req.complexId, req.query));
}

/** GET /products/:id — data for the advanced edit modal (product, images, current sale price and target list). */
export async function detail(req, res) {
  const [p] = await query('SELECT * FROM products WHERE id = ? AND complex_id = ?', [req.params.id, req.complexId]);
  if (!p) throw new HttpError(404, 'Producto no encontrado');
  const target = await resolvePriceTarget(pool, req.complexId, null);
  const [[pp], imgs, cats] = await Promise.all([
    target.list ? query('SELECT precio FROM product_prices WHERE price_list_id = ? AND product_id = ?', [target.list.id, p.id]) : [[]],
    images.listImages(pool, req.complexId, p.id),
    query('SELECT id, nombre FROM categories WHERE complex_id = ? AND deleted_at IS NULL ORDER BY nombre', [req.complexId]),
  ]);
  res.json({
    ...p, precio_venta: pp?.precio ?? null, imagenes: imgs, categorias: cats,
    lista_precios: target.list ? { id: target.list.id, nombre: target.list.nombre } : null,
    limites: { max_imagenes: MAX_IMAGES_PER_PRODUCT },
  });
}

/** Normalizes the optional fields of the advanced edit (undefined = keep the previous value). */
function extraFields(body, before = {}) {
  const pick = (k, fn) => (body[k] === undefined ? before[k] ?? null : fn(body[k]));
  const out = {
    descripcion: pick('descripcion', (v) => cleanText(v).slice(0, 500) || null),
    marca: pick('marca', (v) => cleanText(v).slice(0, 80) || null),
    observaciones: pick('observaciones', (v) => cleanText(v).slice(0, 500) || null),
    alicuota_iva: body.alicuota_iva === undefined || body.alicuota_iva === '' ? (before.alicuota_iva ?? 21) : Number(body.alicuota_iva),
    utilidad: body.utilidad === undefined || body.utilidad === '' ? (before.utilidad ?? 0) : Number(body.utilidad),
    category_id: body.category_id === undefined ? before.category_id ?? null : (body.category_id ? Number(body.category_id) : null),
  };
  if (!IVAS.includes(Number(out.alicuota_iva))) throw new HttpError(400, `IVA inválido: use ${IVAS.join(', ')} %`);
  if (!(out.utilidad >= 0 && out.utilidad <= 1000)) throw new HttpError(400, 'La utilidad debe estar entre 0 y 1000 %');
  return out;
}

/**
 * Sets the sale price (final, VAT included) in the current list of the MINORISTA channel; if the complex has
 * no list it creates "Lista Base" (same as the CSV import). Only if a price was sent and it changed:
 * prices are never recalculated automatically.
 */
async function savePrice(conn, req, productId, raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const precio = Math.round(Number(raw) * 100) / 100;
  if (!(precio > 0 && precio < 1e10)) throw new HttpError(400, 'Precio de venta inválido');
  const target = await resolvePriceTarget(conn, req.complexId, null);
  const list = target.list || await createBaseList(conn, req.complexId);
  const [[prev]] = await conn.query('SELECT precio FROM product_prices WHERE price_list_id = ? AND product_id = ?', [list.id, productId]);
  if (prev && Number(prev.precio) === precio) return null;
  await conn.query(
    `INSERT INTO product_prices (price_list_id, product_id, precio, margen_aplicado) VALUES (?,?,?,NULL)
     ON DUPLICATE KEY UPDATE precio = VALUES(precio), margen_aplicado = NULL`, [list.id, productId, precio]);
  await audit(conn, req, { entidad: 'product', entidadId: productId, accion: 'PRECIO_VENTA',
    valorAnterior: prev ? { precio: Number(prev.precio) } : null, valorNuevo: { precio, lista: list.nombre } });
  return precio;
}

async function assertCategory(conn, complexId, categoryId) {
  if (!categoryId) return;
  const [[c]] = await conn.query('SELECT id FROM categories WHERE id = ? AND complex_id = ? AND deleted_at IS NULL', [categoryId, complexId]);
  if (!c) throw new HttpError(404, 'Categoría no encontrada');
}

export async function create(req, res) {
  requireFields(req.body, ['sku', 'nombre_producto', 'costo_base']);
  const vals = { sku: String(req.body.sku).trim().toUpperCase(), nombre_producto: req.body.nombre_producto, costo_base: req.body.costo_base, unidad_medida: req.body.unidad_medida || 'UN',
    ...extraFields(req.body) };
  const id = await withTransaction(async (conn) => {
    await assertCategory(conn, req.complexId, vals.category_id);
    const [r] = await conn.query(
      `INSERT INTO products (complex_id, sku, nombre_producto, costo_base, unidad_medida, descripcion, marca, observaciones, alicuota_iva, utilidad, category_id)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [req.complexId, vals.sku, vals.nombre_producto, vals.costo_base, vals.unidad_medida, vals.descripcion, vals.marca, vals.observaciones,
        vals.alicuota_iva, vals.utilidad, vals.category_id]);
    await audit(conn, req, { entidad: 'product', entidadId: r.insertId, accion: 'CREACION', valorNuevo: vals });
    await savePrice(conn, req, r.insertId, req.body.precio_venta);
    return r.insertId;
  });
  invalidate(`complex:${req.complexId}:`);
  res.status(201).json({ id });
}

export async function update(req, res) {
  requireFields(req.body, ['sku', 'nombre_producto', 'costo_base']);
  await withTransaction(async (conn) => {
    const [[before]] = await conn.query('SELECT * FROM products WHERE id = ? AND complex_id = ? FOR UPDATE', [req.params.id, req.complexId]);
    if (!before) throw new HttpError(404, 'Producto no encontrado');
    const after = {
      sku: String(req.body.sku).trim().toUpperCase(), nombre_producto: req.body.nombre_producto, costo_base: Number(req.body.costo_base),
      unidad_medida: req.body.unidad_medida || 'UN', activo: req.body.activo === undefined ? before.activo : Number(Boolean(req.body.activo)),
      ...extraFields(req.body, before),
    };
    await assertCategory(conn, req.complexId, after.category_id);
    await conn.query(
      `UPDATE products SET sku = ?, nombre_producto = ?, costo_base = ?, unidad_medida = ?, activo = ?,
              descripcion = ?, marca = ?, observaciones = ?, alicuota_iva = ?, utilidad = ?, category_id = ? WHERE id = ?`,
      [after.sku, after.nombre_producto, after.costo_base, after.unidad_medida, after.activo,
        after.descripcion, after.marca, after.observaciones, after.alicuota_iva, after.utilidad, after.category_id, before.id]);
    await auditChange(conn, req, { entidad: 'product', entidadId: before.id, before, after });
    await savePrice(conn, req, before.id, req.body.precio_venta);
  });
  invalidate(`complex:${req.complexId}:`);
  res.json({ ok: true });
}

// ------------------------------------------------------------------ images (advanced edit)

/** POST /products/:id/images (multipart: imagen, slot=principal|secundaria, replace_id?) */
export async function uploadImage(req, res) {
  const out = await images.addImage(req, Number(req.params.id), req.file?.buffer, { slot: req.body?.slot || 'secundaria', replaceId: req.body?.replace_id || null });
  res.status(201).json(out);
}

/** DELETE /products/:id/images/:imageId — row + files (path validated). */
export async function deleteImage(req, res) {
  await images.removeImage(req, Number(req.params.imageId), Number(req.params.id));
  res.json({ ok: true });
}

/** PATCH /products/:id/images/:imageId/principal */
export async function setPrincipalImage(req, res) {
  await images.setPrincipal(req, Number(req.params.imageId), Number(req.params.id));
  res.json({ ok: true });
}

/** PUT /products/:id/images/order { ids: [secondary ids in the new order] } */
export async function reorderImages(req, res) {
  await images.reorderSecondary(req, Number(req.params.id), req.body?.ids);
  res.json({ ok: true });
}
