/**
 * DB ↔ disk integrity of product images.
 * Lists product_images rows whose files (<base>.webp / _t.webp / .jpg) are NOT in PRODUCT_IMAGE_PATH/<complex>/
 * (e.g. folder lost, wrong PRODUCT_IMAGE_PATH, copy between servers without the uploads). Those rows make the UI
 * request an image that answers 404.
 *
 *   npm run images:verify                 report only (no changes)
 *   npm run images:verify -- --fix        also deletes the broken rows (the product shows "Sin imagen" and the image
 *                                          can be uploaded again); if the main one is deleted, the next one takes its place
 * The opposite case (files without a row) is handled by images:cleanup.
 */
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { pool } from '../../src/config/db.js';
import { UPLOAD_ROOT } from '../../src/services/media.js';

const fix = process.argv.includes('--fix');
try {
  console.log(`Carpeta de imágenes: ${UPLOAD_ROOT}${fs.existsSync(UPLOAD_ROOT) ? '' : '  (NO EXISTE)'}`);
  const [rows] = await pool.query(
    `SELECT i.id, i.product_id, i.archivo, i.es_principal, p.complex_id, p.sku
       FROM product_images i JOIN products p ON p.id = i.product_id WHERE i.deleted_at IS NULL ORDER BY p.complex_id, i.id`);
  const broken = rows.filter((r) => !['.webp', '_t.webp'].every((s) => fs.existsSync(path.join(UPLOAD_ROOT, String(r.complex_id), `${r.archivo}${s}`))));
  console.log(`Imágenes en BD: ${rows.length} · con archivo: ${rows.length - broken.length} · SIN archivo: ${broken.length}`);
  if (broken.length) console.table(broken.map((r) => ({ image_id: r.id, complejo: r.complex_id, sku: r.sku, archivo: r.archivo, principal: Boolean(r.es_principal) })));
  if (fix && broken.length) {
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      for (const r of broken) {
        await conn.query('DELETE FROM product_images WHERE id = ?', [r.id]);
        if (r.es_principal) {
          await conn.query('UPDATE product_images SET es_principal = 1, orden = 0 WHERE product_id = ? AND deleted_at IS NULL ORDER BY orden, id LIMIT 1', [r.product_id]);
        }
      }
      await conn.commit();
      console.log(`Eliminadas ${broken.length} filas sin archivo.`);
    } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
  } else if (broken.length) {
    console.log('Sin cambios. Para eliminar esas filas: npm run images:verify -- --fix');
  }
} catch (e) {
  console.error(`Error: ${e.message}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
