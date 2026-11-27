import { pool, query, withTransaction } from '../config/db.js';
import { HttpError, requireFields } from '../utils/http.js';
import { audit, auditChange } from '../services/audit.js';
import { imageUrls, storeImage } from '../services/media.js';
import * as images from '../services/productImages.js';
import { catalogData } from '../services/catalog.js';
import { invalidate } from '../services/cache.js';
import { slugify } from '../utils/text.js';

/**
 * Administración del catálogo digital: configuración, categorías, datos de catálogo del producto,
 * imágenes, banners, logo e historial de pedidos recibidos. Permiso: catalogo.gestionar.
 */
const SETTINGS_FIELDS = ['publico', 'slug', 'titulo', 'subtitulo', 'sales_channel_id', 'mostrar_precios', 'mostrar_stock', 'whatsapp', 'email_pedidos'];

export async function getSettings(req, res) {
  const [s] = await query('SELECT * FROM catalog_settings WHERE complex_id = ?', [req.complexId]);
  if (!s) throw new HttpError(404, 'Catálogo sin configurar');
  res.json({ ...s, logo: imageUrls(req.complexId, s.logo_archivo) });
}

export async function updateSettings(req, res) {
  const b = req.body;
  await withTransaction(async (conn) => {
    const [[before]] = await conn.query('SELECT * FROM catalog_settings WHERE complex_id = ? FOR UPDATE', [req.complexId]);
    if (!before) throw new HttpError(404, 'Catálogo sin configurar');
    const after = {
      publico: b.publico === undefined ? before.publico : Number(Boolean(b.publico)),
      slug: b.slug !== undefined ? slugify(b.slug) : before.slug,
      titulo: b.titulo !== undefined ? String(b.titulo).trim() : before.titulo,
      subtitulo: b.subtitulo !== undefined ? (String(b.subtitulo).trim() || null) : before.subtitulo,
      sales_channel_id: b.sales_channel_id !== undefined ? (b.sales_channel_id ? Number(b.sales_channel_id) : null) : before.sales_channel_id,
      mostrar_precios: b.mostrar_precios === undefined ? before.mostrar_precios : Number(Boolean(b.mostrar_precios)),
      mostrar_stock: b.mostrar_stock === undefined ? before.mostrar_stock : Number(Boolean(b.mostrar_stock)),
      whatsapp: b.whatsapp !== undefined ? (String(b.whatsapp).replace(/\D/g, '') || null) : before.whatsapp,
      email_pedidos: b.email_pedidos !== undefined ? (String(b.email_pedidos).trim().toLowerCase() || null) : before.email_pedidos,
    };
    if (!after.titulo) throw new HttpError(400, 'El título es obligatorio');
    if (!after.slug || after.slug.length < 3) throw new HttpError(400, 'La dirección pública debe tener al menos 3 caracteres (letras, números y guiones)');
    if (after.whatsapp && (after.whatsapp.length < 10 || after.whatsapp.length > 15)) throw new HttpError(400, 'WhatsApp: número completo con código de país, solo dígitos (ej. 5491155550000)');
    if (after.email_pedidos && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(after.email_pedidos)) throw new HttpError(400, 'Email de pedidos inválido');
    if (after.sales_channel_id) {
      const [[ch]] = await conn.query('SELECT id FROM sales_channels WHERE id = ? AND complex_id = ?', [after.sales_channel_id, req.complexId]);
      if (!ch) throw new HttpError(400, 'Canal inválido');
    }
    await conn.query(
      `UPDATE catalog_settings SET publico = ?, slug = ?, titulo = ?, subtitulo = ?, sales_channel_id = ?, mostrar_precios = ?, mostrar_stock = ?,
              whatsapp = ?, email_pedidos = ? WHERE complex_id = ?`,
      [...SETTINGS_FIELDS.map((k) => after[k]), req.complexId]);
    await auditChange(conn, req, { entidad: 'catalog_settings', entidadId: req.complexId, before, after, fields: SETTINGS_FIELDS });
  });
  invalidate(`complex:${req.complexId}:`);
  res.json({ ok: true });
}

export async function uploadLogo(req, res) {
  const base = await storeImage(req.file?.buffer, req.complexId, 'logo');
  await withTransaction(async (conn) => {
    await conn.query('UPDATE catalog_settings SET logo_archivo = ? WHERE complex_id = ?', [base, req.complexId]);
    await audit(conn, req, { entidad: 'catalog_settings', entidadId: req.complexId, accion: 'LOGO', valorNuevo: { archivo: base } });
  });
  invalidate(`complex:${req.complexId}:`);
  res.status(201).json(imageUrls(req.complexId, base));
}

// ----------------------------------------------------------------- Categorías

export async function listCategories(req, res) {
  res.json(await query(
    `SELECT c.id, c.nombre, c.slug, c.orden, c.activo, COUNT(p.id) AS productos
       FROM categories c LEFT JOIN products p ON p.category_id = c.id AND p.activo = 1
      WHERE c.complex_id = ? AND c.deleted_at IS NULL GROUP BY c.id ORDER BY c.orden, c.nombre`, [req.complexId]));
}

export async function createCategory(req, res) {
  requireFields(req.body, ['nombre']);
  const nombre = String(req.body.nombre).trim();
  const id = await withTransaction(async (conn) => {
    const [r] = await conn.query('INSERT INTO categories (complex_id, nombre, slug, orden) VALUES (?,?,?,?)',
      [req.complexId, nombre, slugify(nombre), Number(req.body.orden) || 0]);
    await audit(conn, req, { entidad: 'category', entidadId: r.insertId, accion: 'CREACION', valorNuevo: { nombre } });
    return r.insertId;
  });
  invalidate(`complex:${req.complexId}:`);
  res.status(201).json({ id });
}

export async function updateCategory(req, res) {
  await withTransaction(async (conn) => {
    const [[before]] = await conn.query('SELECT * FROM categories WHERE id = ? AND complex_id = ? AND deleted_at IS NULL FOR UPDATE', [req.params.id, req.complexId]);
    if (!before) throw new HttpError(404, 'Categoría no encontrada');
    const nombre = req.body.nombre !== undefined ? String(req.body.nombre).trim() : before.nombre;
    const after = { nombre, slug: slugify(nombre), orden: req.body.orden !== undefined ? Number(req.body.orden) || 0 : before.orden,
      activo: req.body.activo === undefined ? before.activo : Number(Boolean(req.body.activo)) };
    await conn.query('UPDATE categories SET nombre = ?, slug = ?, orden = ?, activo = ? WHERE id = ?', [after.nombre, after.slug, after.orden, after.activo, before.id]);
    await auditChange(conn, req, { entidad: 'category', entidadId: before.id, before, after });
  });
  invalidate(`complex:${req.complexId}:`);
  res.json({ ok: true });
}

/** Baja lógica: los productos quedan "sin categoría". */
export async function removeCategory(req, res) {
  await withTransaction(async (conn) => {
    const [r] = await conn.query('UPDATE categories SET deleted_at = NOW(), activo = 0, slug = CONCAT(slug, "-baja-", id) WHERE id = ? AND complex_id = ? AND deleted_at IS NULL', [req.params.id, req.complexId]);
    if (!r.affectedRows) throw new HttpError(404, 'Categoría no encontrada');
    await conn.query('UPDATE products SET category_id = NULL WHERE category_id = ?', [req.params.id]);
    await audit(conn, req, { entidad: 'category', entidadId: Number(req.params.id), accion: 'BAJA' });
  });
  invalidate(`complex:${req.complexId}:`);
  res.json({ ok: true });
}

// ----------------------------------------------------------------- Producto: datos de catálogo e imágenes

/** Productos con datos de catálogo e imágenes (2 consultas). */
export async function listProducts(req, res) {
  const products = await query(
    `SELECT p.id, p.sku, p.nombre_producto, p.descripcion, p.category_id, p.destacado, p.activo FROM products p
      WHERE p.complex_id = ? ORDER BY p.destacado DESC, p.nombre_producto`, [req.complexId]);
  const images = await query(
    `SELECT i.id, i.product_id, i.archivo, i.es_principal, i.orden FROM product_images i JOIN products p ON p.id = i.product_id
      WHERE p.complex_id = ? AND i.deleted_at IS NULL ORDER BY i.es_principal DESC, i.orden, i.id`, [req.complexId]);
  const byProduct = {};
  for (const i of images) (byProduct[i.product_id] ||= []).push({ id: i.id, es_principal: Boolean(i.es_principal), ...imageUrls(req.complexId, i.archivo) });
  res.json(products.map((p) => ({ ...p, imagenes: byProduct[p.id] || [] })));
}

export async function updateProductCatalog(req, res) {
  const b = req.body;
  await withTransaction(async (conn) => {
    const [[before]] = await conn.query('SELECT id, descripcion, category_id, destacado FROM products WHERE id = ? AND complex_id = ? FOR UPDATE', [req.params.id, req.complexId]);
    if (!before) throw new HttpError(404, 'Producto no encontrado');
    const after = {
      descripcion: b.descripcion !== undefined ? (String(b.descripcion).trim().slice(0, 500) || null) : before.descripcion,
      category_id: b.category_id !== undefined ? (b.category_id ? Number(b.category_id) : null) : before.category_id,
      destacado: b.destacado === undefined ? before.destacado : Number(Boolean(b.destacado)),
    };
    if (after.category_id) {
      const [[c]] = await conn.query('SELECT id FROM categories WHERE id = ? AND complex_id = ? AND deleted_at IS NULL', [after.category_id, req.complexId]);
      if (!c) throw new HttpError(400, 'Categoría inválida');
    }
    await conn.query('UPDATE products SET descripcion = ?, category_id = ?, destacado = ? WHERE id = ?', [after.descripcion, after.category_id, after.destacado, before.id]);
    await auditChange(conn, req, { entidad: 'product', entidadId: before.id, accion: 'CATALOGO', before, after });
  });
  invalidate(`complex:${req.complexId}:`);
  res.json({ ok: true });
}

// Product images: same service as the advanced edit in Products (limits from .env, physical deletion of files)
export async function uploadProductImage(req, res) {
  const out = await images.addImage(req, Number(req.params.id), req.file?.buffer, { slot: req.body?.slot || 'secundaria' });
  res.status(201).json(out);
}

export async function setMainImage(req, res) {
  await images.setPrincipal(req, Number(req.params.id));
  res.json({ ok: true });
}

/** Deletes the image (row + files); if it was the main one, the next one takes its place. */
export async function removeImage(req, res) {
  await images.removeImage(req, Number(req.params.id));
  res.json({ ok: true });
}

// ----------------------------------------------------------------- Banners

export async function listBanners(req, res) {
  const rows = await query('SELECT id, archivo, titulo, orden, activo FROM catalog_banners WHERE complex_id = ? AND deleted_at IS NULL ORDER BY orden, id', [req.complexId]);
  res.json(rows.map((b) => ({ ...b, ...imageUrls(req.complexId, b.archivo) })));
}

export async function uploadBanner(req, res) {
  const base = await storeImage(req.file?.buffer, req.complexId, 'banner');
  const id = await withTransaction(async (conn) => {
    const [r] = await conn.query('INSERT INTO catalog_banners (complex_id, archivo, titulo, orden) VALUES (?,?,?,?)',
      [req.complexId, base, req.body?.titulo ? String(req.body.titulo).slice(0, 120) : null, Number(req.body?.orden) || 0]);
    await audit(conn, req, { entidad: 'catalog_banner', entidadId: r.insertId, accion: 'CREACION', valorNuevo: { archivo: base } });
    return r.insertId;
  });
  invalidate(`complex:${req.complexId}:`);
  res.status(201).json({ id, ...imageUrls(req.complexId, base) });
}

export async function removeBanner(req, res) {
  await withTransaction(async (conn) => {
    const [r] = await conn.query('UPDATE catalog_banners SET deleted_at = NOW(), activo = 0 WHERE id = ? AND complex_id = ? AND deleted_at IS NULL', [req.params.id, req.complexId]);
    if (!r.affectedRows) throw new HttpError(404, 'Banner no encontrado');
    await audit(conn, req, { entidad: 'catalog_banner', entidadId: Number(req.params.id), accion: 'BAJA' });
  });
  invalidate(`complex:${req.complexId}:`);
  res.json({ ok: true });
}

// ----------------------------------------------------------------- Pedidos recibidos

export async function listRequests(req, res) {
  const where = ['r.complex_id = ?'];
  const params = [req.complexId];
  if (req.query.estado) { where.push('r.estado = ?'); params.push(req.query.estado); }
  const reqs = await query(
    `SELECT r.*, o.estado AS order_estado FROM catalog_requests r LEFT JOIN orders o ON o.id = r.order_id
      WHERE ${where.join(' AND ')} ORDER BY r.id DESC LIMIT 200`, params);
  if (!reqs.length) return res.json([]);
  const items = await query(
    `SELECT i.request_id, i.product_id, i.cantidad, i.precio_unitario, p.sku, p.nombre_producto
       FROM catalog_request_items i JOIN products p ON p.id = i.product_id WHERE i.request_id IN (?)`, [reqs.map((r) => r.id)]);
  const by = {};
  for (const i of items) (by[i.request_id] ||= []).push(i);
  res.json(reqs.map((r) => ({ ...r, items: by[r.id] || [] })));
}

export async function updateRequest(req, res) {
  if (!['NUEVO', 'CONTACTADO', 'CONVERTIDO', 'DESCARTADO'].includes(req.body?.estado)) throw new HttpError(400, 'Estado inválido');
  await withTransaction(async (conn) => {
    const [[before]] = await conn.query('SELECT id, estado FROM catalog_requests WHERE id = ? AND complex_id = ? FOR UPDATE', [req.params.id, req.complexId]);
    if (!before) throw new HttpError(404, 'Pedido no encontrado');
    await conn.query('UPDATE catalog_requests SET estado = ? WHERE id = ?', [req.body.estado, before.id]);
    await audit(conn, req, { entidad: 'catalog_request', entidadId: before.id, accion: 'CAMBIO_ESTADO', estadoAnterior: before.estado, estadoNuevo: req.body.estado });
  });
  invalidate(`complex:${req.complexId}:`);
  res.json({ ok: true });
}

/** Vista previa interna (aunque el catálogo no sea público). */
export async function preview(req, res) {
  const [s] = await query(
    'SELECT cs.*, c.nombre AS complejo FROM catalog_settings cs JOIN complexes c ON c.id = cs.complex_id WHERE cs.complex_id = ?', [req.complexId]);
  if (!s) throw new HttpError(404, 'Catálogo sin configurar');
  res.json(stripPrivate(await catalogData(pool, s)));
}

/** Quita los campos internos (_archivo, _imagen, _logo) antes de responder. */
export function stripPrivate(data) {
  return JSON.parse(JSON.stringify(data, (k, v) => (k.startsWith('_') ? undefined : v)));
}
