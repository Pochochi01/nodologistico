import { pool, withTransaction } from '../config/db.js';
import { HttpError } from '../utils/http.js';
import { audit } from './audit.js';
import { invalidate } from './cache.js';
import { MAX_IMAGES_PER_PRODUCT, UPLOAD_ROOT, deleteImageFiles, imageUrls, storeImage } from './media.js';
import { logEvent } from '../utils/logger.js';

/** Upload trace (IMAGE_DEBUG=1): received → processed → saved → URL returned. Off by default. */
const trace = (msg, data) => { if (process.env.IMAGE_DEBUG === '1') { logEvent('info', `[imagen] ${msg}`, data); console.log(`[imagen] ${msg}`, JSON.stringify(data)); } };

/**
 * Product images (product_images): 1 main + up to MAX_IMAGES_PER_PRODUCT−1 secondary, ordered by `orden`.
 * Shared by Products (advanced edit) and Digital catalog.
 *
 * Consistency between DB and disk:
 *  - the file is processed and saved BEFORE the transaction; if the transaction fails, it is deleted;
 *  - files of deleted/replaced images are deleted AFTER the commit (if the commit fails, nothing is lost).
 * If there is no main image, the first image uploaded or remaining becomes the main one (the catalog always shows one).
 */

/** Product images in display order (main first). */
export async function listImages(db, complexId, productId) {
  const [rows] = await db.query(
    `SELECT i.id, i.archivo, i.es_principal, i.orden FROM product_images i JOIN products p ON p.id = i.product_id
      WHERE i.product_id = ? AND p.complex_id = ? AND i.deleted_at IS NULL ORDER BY i.es_principal DESC, i.orden, i.id`,
    [productId, complexId]);
  return rows.map((r) => ({ id: r.id, es_principal: Boolean(r.es_principal), orden: r.orden, ...imageUrls(complexId, r.archivo) }));
}

async function lockProductImages(conn, complexId, productId) {
  const [[p]] = await conn.query('SELECT id FROM products WHERE id = ? AND complex_id = ? FOR UPDATE', [productId, complexId]);
  if (!p) throw new HttpError(404, 'Producto no encontrado');
  const [imgs] = await conn.query('SELECT id, archivo, es_principal, orden FROM product_images WHERE product_id = ? AND deleted_at IS NULL ORDER BY orden, id FOR UPDATE', [productId]);
  return imgs;
}

/**
 * Uploads an image to a slot.
 * @param slot      'principal' | 'secundaria'
 * @param replaceId image to replace (same slot); its row and files are deleted
 */
export async function addImage(req, productId, buffer, { slot = 'secundaria', replaceId = null } = {}) {
  if (!['principal', 'secundaria'].includes(slot)) throw new HttpError(400, 'slot inválido (principal o secundaria)');
  const complexId = req.complexId;
  trace('recibida', { complex_id: complexId, product_id: productId, campo: req.file?.fieldname, mime: req.file?.mimetype, bytes: buffer?.length ?? 0, slot, replaceId });
  const base = await storeImage(buffer, complexId, 'producto');
  trace('procesada y guardada', { archivo: base, carpeta: `${UPLOAD_ROOT}/${complexId}` });
  let replaced = null;
  try {
    const id = await withTransaction(async (conn) => {
      const imgs = await lockProductImages(conn, complexId, productId);
      const principal = imgs.find((i) => i.es_principal);
      const secundarias = imgs.filter((i) => !i.es_principal);
      if (replaceId) {
        replaced = imgs.find((i) => i.id === Number(replaceId));
        if (!replaced) throw new HttpError(404, 'La imagen a reemplazar no existe');
      } else if (slot === 'principal' && principal) {
        replaced = principal; // uploading a main image when one exists = replacing it
      } else if (slot === 'secundaria' && secundarias.length >= MAX_IMAGES_PER_PRODUCT - 1) {
        throw new HttpError(409, `Máximo ${MAX_IMAGES_PER_PRODUCT - 1} imágenes adicionales por producto`);
      }
      const esPrincipal = replaced ? Boolean(replaced.es_principal) : (slot === 'principal' || !principal);
      const orden = replaced ? replaced.orden : (esPrincipal ? 0 : Math.max(0, ...secundarias.map((s) => s.orden)) + 1);
      if (replaced) await conn.query('DELETE FROM product_images WHERE id = ?', [replaced.id]);
      const [r] = await conn.query('INSERT INTO product_images (product_id, archivo, orden, es_principal) VALUES (?,?,?,?)', [productId, base, orden, esPrincipal ? 1 : 0]);
      await audit(conn, req, {
        entidad: 'product', entidadId: Number(productId), accion: replaced ? 'IMAGEN_REEMPLAZO' : 'IMAGEN_ALTA',
        valorAnterior: replaced ? { image_id: replaced.id, archivo: replaced.archivo } : null,
        valorNuevo: { image_id: r.insertId, archivo: base, principal: esPrincipal },
      });
      return r.insertId;
    });
    if (replaced) await deleteImageFiles(complexId, replaced.archivo);
    invalidate(`complex:${complexId}:`);
    trace('registrada en BD', { image_id: id, product_id: productId, ...imageUrls(complexId, base) });
    return { id, es_principal: replaced ? Boolean(replaced.es_principal) : undefined, ...imageUrls(complexId, base) };
  } catch (e) {
    await deleteImageFiles(complexId, base); // the transaction failed: the new file must not stay orphaned
    throw e;
  }
}

/** Deletes an image (row + files). If it was the main one, the first secondary takes its place. */
export async function removeImage(req, imageId, productId = null) {
  const complexId = req.complexId;
  const img = await withTransaction(async (conn) => {
    const [[i]] = await conn.query(
      `SELECT i.* FROM product_images i JOIN products p ON p.id = i.product_id
        WHERE i.id = ? AND p.complex_id = ? AND i.deleted_at IS NULL ${productId ? 'AND i.product_id = ?' : ''} FOR UPDATE`,
      productId ? [imageId, complexId, productId] : [imageId, complexId]);
    if (!i) throw new HttpError(404, 'Imagen no encontrada');
    await conn.query('DELETE FROM product_images WHERE id = ?', [i.id]);
    if (i.es_principal) {
      await conn.query('UPDATE product_images SET es_principal = 1, orden = 0 WHERE product_id = ? AND deleted_at IS NULL ORDER BY orden, id LIMIT 1', [i.product_id]);
    }
    await audit(conn, req, { entidad: 'product', entidadId: i.product_id, accion: 'IMAGEN_BAJA', valorAnterior: { image_id: i.id, archivo: i.archivo, principal: Boolean(i.es_principal) } });
    return i;
  });
  await deleteImageFiles(complexId, img.archivo);
  invalidate(`complex:${complexId}:`);
}

/** Marks an image as the main one (the previous main becomes the first secondary). */
export async function setPrincipal(req, imageId, productId = null) {
  await withTransaction(async (conn) => {
    const [[i]] = await conn.query(
      `SELECT i.* FROM product_images i JOIN products p ON p.id = i.product_id
        WHERE i.id = ? AND p.complex_id = ? AND i.deleted_at IS NULL ${productId ? 'AND i.product_id = ?' : ''} FOR UPDATE`,
      productId ? [imageId, req.complexId, productId] : [imageId, req.complexId]);
    if (!i) throw new HttpError(404, 'Imagen no encontrada');
    if (i.es_principal) return;
    await conn.query('UPDATE product_images SET es_principal = 0, orden = ? WHERE product_id = ? AND es_principal = 1', [i.orden, i.product_id]);
    await conn.query('UPDATE product_images SET es_principal = 1, orden = 0 WHERE id = ?', [i.id]);
    await audit(conn, req, { entidad: 'product', entidadId: i.product_id, accion: 'IMAGEN_PRINCIPAL', valorNuevo: { image_id: i.id } });
  });
  invalidate(`complex:${req.complexId}:`);
}

/** Reorders the secondary images: `ids` = all the product's secondaries in the new order. */
export async function reorderSecondary(req, productId, ids) {
  if (!Array.isArray(ids) || !ids.length) throw new HttpError(400, 'Indique el orden de las imágenes adicionales');
  await withTransaction(async (conn) => {
    const imgs = await lockProductImages(conn, req.complexId, productId);
    const sec = imgs.filter((i) => !i.es_principal).map((i) => i.id);
    const want = ids.map(Number);
    if (want.length !== sec.length || new Set(want).size !== want.length || !want.every((id) => sec.includes(id))) {
      throw new HttpError(400, 'El orden debe incluir exactamente las imágenes adicionales del producto');
    }
    for (let k = 0; k < want.length; k++) await conn.query('UPDATE product_images SET orden = ? WHERE id = ?', [k + 1, want[k]]);
    await audit(conn, req, { entidad: 'product', entidadId: Number(productId), accion: 'IMAGEN_ORDEN', valorNuevo: { orden: want } });
  });
  invalidate(`complex:${req.complexId}:`);
}

/**
 * Cleanup: rows soft-deleted by the previous version (deleted_at) and files on disk that no row
 * references (orphans). Used by `npm run images:cleanup`. Covers logos, banners and products.
 */
export async function cleanupOrphans(complexId, { dryRun = false, listStoredBases } = {}) {
  const [dead] = await pool.query(
    `SELECT i.id, i.archivo FROM product_images i JOIN products p ON p.id = i.product_id WHERE p.complex_id = ? AND i.deleted_at IS NOT NULL`, [complexId]);
  const [live] = await pool.query(
    `SELECT i.archivo FROM product_images i JOIN products p ON p.id = i.product_id WHERE p.complex_id = ? AND i.deleted_at IS NULL
     UNION SELECT logo_archivo FROM catalog_settings WHERE complex_id = ? AND logo_archivo IS NOT NULL
     UNION SELECT archivo FROM catalog_banners WHERE complex_id = ? AND deleted_at IS NULL
     UNION SELECT comprobante FROM cash_expenses WHERE complex_id = ? AND comprobante IS NOT NULL`, [complexId, complexId, complexId, complexId]);
  const used = new Set(live.map((r) => r.archivo));
  const stored = await listStoredBases(complexId);
  const orphans = [...stored].filter((b) => !used.has(b));
  if (!dryRun) {
    if (dead.length) await pool.query('DELETE FROM product_images WHERE id IN (?)', [dead.map((d) => d.id)]);
    for (const b of new Set([...orphans, ...dead.map((d) => d.archivo)])) if (!used.has(b)) await deleteImageFiles(complexId, b);
  }
  return { filas_borradas: dead.length, archivos_huerfanos: orphans.length };
}
