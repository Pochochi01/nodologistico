import crypto from 'node:crypto';
import path from 'node:path';
import multer from 'multer';
import { pool, query } from '../config/db.js';
import { HttpError } from '../utils/http.js';
import { audit } from '../services/audit.js';
import { invalidate } from '../services/cache.js';
import { logEvent } from '../utils/logger.js';
import { cleanText } from '../utils/text.js';
import { IMPORT_LIMITS, applyPlan, buildPlan, loadContext, parseCsv, resolvePriceTarget, targetInfo } from '../services/productImport.js';

/**
 * Importación de artículos por CSV. Solo para complejos con complexes.importacion_articulos = 1
 * (hoy: MotoRepuestos Prieto) y usuarios con el permiso productos.importar.
 */

// Navegadores en Windows envían los .csv como application/vnd.ms-excel; algunos como text/plain u octet-stream.
const CSV_MIME = new Set(['text/csv', 'application/csv', 'text/plain', 'application/vnd.ms-excel', 'text/comma-separated-values', 'application/octet-stream']);

const uploadCsv = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: IMPORT_LIMITS.maxBytes, files: 1, fields: 10 },
  fileFilter: (_req, file, cb) => (
    path.extname(file.originalname || '').toLowerCase() === '.csv' && CSV_MIME.has(file.mimetype)
      ? cb(null, true) : cb(new HttpError(400, 'Formato no admitido: suba un archivo .csv'))),
}).single('archivo');

export const upload = (req, res, next) => uploadCsv(req, res, (err) => {
  if (!err) return next();
  if (err.code === 'LIMIT_FILE_SIZE') return next(new HttpError(413, `El archivo supera ${IMPORT_LIMITS.maxBytes / 1024 / 1024} MB`));
  return next(err instanceof HttpError ? err : new HttpError(400, err.message));
});

/** Middleware: la función solo existe para los complejos habilitados (404 para el resto: no se revela). */
export async function requireEnabled(req, _res, next) {
  const [c] = await query('SELECT importacion_articulos FROM complexes WHERE id = ?', [req.complexId]);
  if (!c?.importacion_articulos) throw new HttpError(404, 'Función no disponible para este complejo');
  next();
}

function readFile(req) {
  if (!req.file?.buffer?.length) throw new HttpError(400, 'Adjunte el archivo CSV (campo "archivo")');
  const sha256 = crypto.createHash('sha256').update(req.file.buffer).digest('hex');
  const archivo = cleanText(path.basename(req.file.originalname)).slice(0, 255) || 'importacion.csv';
  const posId = req.body.point_of_sale_id ? Number(req.body.point_of_sale_id) : null;
  if (posId !== null && !Number.isInteger(posId)) throw new HttpError(400, 'Punto de venta inválido');
  return { ...parseCsv(req.file.buffer), sha256, archivo, posId };
}

/** Paso 2-3: analiza el archivo sin escribir nada y devuelve resumen + detalle por fila. */
export async function preview(req, res) {
  const f = readFile(req);
  const ctx = await loadContext(pool, req.complexId, f.posId);
  const plan = buildPlan(f.rows, ctx);
  res.json({ archivo: f.archivo, sha256: f.sha256, destino: targetInfo(ctx.target), resumen: plan.resumen, filas: plan.filas });
}

/**
 * Paso 4: confirma. Se reenvía el mismo archivo (se verifica con el sha256 de la vista previa) y el plan se
 * recalcula dentro de la transacción. Una importación a la vez por complejo (GET_LOCK). Las filas con error se omiten.
 */
export async function confirm(req, res) {
  const f = readFile(req);
  if (req.body.sha256 && req.body.sha256 !== f.sha256) throw new HttpError(409, 'El archivo cambió desde la vista previa: vuelva a analizarlo');
  const lockName = `product_import:${req.complexId}`;
  const conn = await pool.getConnection();
  try {
    const [[{ got }]] = await conn.query('SELECT GET_LOCK(?, 0) AS got', [lockName]);
    if (!got) throw new HttpError(409, 'Ya hay una importación en curso para este complejo');
    let result;
    try {
      await conn.beginTransaction();
      const ctx = await loadContext(conn, req.complexId, f.posId);
      const plan = buildPlan(f.rows, ctx);
      const r = plan.resumen;
      if (!r.productos_crear && !r.productos_actualizar) throw new HttpError(400, 'No hay artículos para crear ni actualizar');
      const applied = await applyPlan(conn, plan, ctx);
      const [ins] = await conn.query(
        `INSERT INTO product_imports (complex_id, user_id, archivo, sha256, price_list_id, filas, creados, actualizados, sin_cambios, errores,
                                      categorias_nuevas, proveedores_nuevos, relaciones_nuevas, precios)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [req.complexId, req.user.id, f.archivo, f.sha256, applied.list?.id ?? null, r.filas, r.productos_crear, r.productos_actualizar,
          r.sin_cambios, r.errores, r.categorias_crear, r.proveedores_crear, applied.relaciones, applied.precios],
      );
      result = {
        id: ins.insertId, archivo: f.archivo, resumen: { ...r, relaciones_crear: applied.relaciones, precios_actualizar: applied.precios },
        lista: applied.list ? { id: applied.list.id, nombre: applied.list.nombre } : null,
        errores: plan.filas.filter((x) => x.estado === 'ERROR'),
      };
      await audit(conn, req, {
        entidad: 'product_import', entidadId: ins.insertId, accion: 'IMPORTACION', valorNuevo: result.resumen,
        detalle: { archivo: f.archivo, sha256: f.sha256, lista: result.lista, punto_venta_id: f.posId },
      });
      await conn.commit();
    } catch (e) {
      await conn.rollback();
      throw e;
    } finally {
      await conn.query('SELECT RELEASE_LOCK(?)', [lockName]);
    }
    invalidate(`complex:${req.complexId}:`);
    logEvent('info', 'Importación de artículos CSV', { complex_id: req.complexId, user_id: req.user.id, import_id: result.id, archivo: f.archivo, ...result.resumen });
    res.status(201).json(result);
  } finally {
    conn.release();
  }
}

/** Opciones de la pantalla: puntos de venta (con su canal) y la lista de precios destino por defecto. */
export async function config(req, res) {
  const [ctx, pos] = await Promise.all([
    resolvePriceTarget(pool, req.complexId, null),
    query(
      `SELECT p.id, p.codigo, p.nombre, sc.nombre AS canal FROM points_of_sale p LEFT JOIN sales_channels sc ON sc.id = p.sales_channel_id
        WHERE p.complex_id = ? AND p.activo = 1 ORDER BY p.nombre`, [req.complexId]),
  ]);
  res.json({ destino: targetInfo(ctx), puntos_venta: pos, limites: { max_mb: IMPORT_LIMITS.maxBytes / 1024 / 1024, max_filas: IMPORT_LIMITS.maxRows } });
}

/** Últimas importaciones del complejo. */
export async function history(req, res) {
  res.json(await query(
    `SELECT i.*, u.nombre AS usuario, pl.nombre AS lista
       FROM product_imports i JOIN users u ON u.id = i.user_id LEFT JOIN price_lists pl ON pl.id = i.price_list_id
      WHERE i.complex_id = ? ORDER BY i.id DESC LIMIT 20`,
    [req.complexId],
  ));
}
