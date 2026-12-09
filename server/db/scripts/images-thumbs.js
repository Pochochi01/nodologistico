/**
 * Regenerates the thumbnails (<base>_t.webp) of the EXISTING product images with the current format:
 * uniform 480×480 square, fit cover centred (services/media.js · PRODUCT_THUMB). New uploads already get it.
 * Source: the main variant <base>.webp (≤1400 px, uncropped). The original files are never touched; each thumbnail
 * is written to a temp file and renamed over the old one (atomic: a failure leaves the previous thumbnail in place).
 *
 *   npm run images:thumbs [-- --dry-run] [-- --complejo <id>]
 */
import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { pool } from '../../src/config/db.js';
import { PRODUCT_THUMB, UPLOAD_ROOT } from '../../src/services/media.js';

const dryRun = process.argv.includes('--dry-run');
const ci = process.argv.indexOf('--complejo');
const onlyComplex = ci > 0 ? Number(process.argv[ci + 1]) : null;
const BASE_RE = /^[plbc][0-9a-f]{32}$/; // same names storeImage generates (services/media.js)

try {
  const [rows] = await pool.query(
    `SELECT DISTINCT p.complex_id, i.archivo FROM product_images i JOIN products p ON p.id = i.product_id
      WHERE i.deleted_at IS NULL ${onlyComplex ? 'AND p.complex_id = ?' : ''}`, onlyComplex ? [onlyComplex] : []);
  const stats = { imagenes: rows.length, regeneradas: 0, sin_original: 0, errores: 0, kb_antes: 0, kb_despues: 0 };
  for (const r of rows) {
    if (!BASE_RE.test(r.archivo)) { stats.errores += 1; continue; }
    const dir = path.join(UPLOAD_ROOT, String(r.complex_id));
    const main = path.join(dir, `${r.archivo}.webp`);
    const out = path.join(dir, `${r.archivo}_t.webp`);
    try { await fs.access(main); } catch { stats.sin_original += 1; continue; }
    try {
      const before = await fs.stat(out).then((s) => s.size).catch(() => 0);
      const buf = await sharp(main).resize(PRODUCT_THUMB, PRODUCT_THUMB, { fit: 'cover', position: 'centre' })
        .webp({ quality: 74, effort: 5, smartSubsample: true }).toBuffer();
      stats.kb_antes += before / 1024; stats.kb_despues += buf.length / 1024;
      if (!dryRun) { const tmp = `${out}.tmp`; await fs.writeFile(tmp, buf); await fs.rename(tmp, out); }
      stats.regeneradas += 1;
    } catch (e) {
      stats.errores += 1;
      console.error(`No se pudo procesar ${r.archivo}: ${e.message}`);
    }
  }
  stats.kb_antes = Math.round(stats.kb_antes); stats.kb_despues = Math.round(stats.kb_despues);
  if (dryRun) console.log('SIMULACIÓN (sin cambios):');
  console.table([stats]);
} catch (e) {
  console.error(`Error: ${e.message}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
