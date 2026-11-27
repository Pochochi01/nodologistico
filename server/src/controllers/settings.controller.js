import { query, withTransaction } from '../config/db.js';
import { invalidate } from '../services/cache.js';
import { HttpError } from '../utils/http.js';
import { auditChange } from '../services/audit.js';

const FIELDS = ['inventory_rotation_method', 'bloquear_productos_vencidos', 'auth_code_minutos'];

/** Administración → Configuración → Logística (por complejo). */
export async function getLogistics(req, res) {
  const [row] = await query(`SELECT ${FIELDS.join(', ')} FROM complexes WHERE id = ?`, [req.complexId]);
  if (!row) throw new HttpError(404, 'Complejo no encontrado');
  // Alertas para el administrador: vencidos con stock en el depósito
  const [venc] = await query(
    `SELECT COUNT(DISTINCT b.id) AS lotes, COALESCE(SUM(bl.cantidad),0) AS unidades
       FROM batch_locations bl JOIN inventory_batches b ON b.id = bl.batch_id JOIN storage_locations sl ON sl.id = bl.location_id
      WHERE sl.complex_id = ? AND bl.deleted_at IS NULL AND bl.cantidad > 0 AND b.fecha_vencimiento < CURDATE()`, [req.complexId]);
  res.json({ ...row, bloquear_productos_vencidos: Boolean(row.bloquear_productos_vencidos), vencidos: venc });
}

export async function updateLogistics(req, res) {
  const b = req.body;
  if (b.inventory_rotation_method !== undefined && !['FIFO', 'FEFO'].includes(b.inventory_rotation_method)) {
    throw new HttpError(400, 'La política debe ser FIFO o FEFO');
  }
  if (b.auth_code_minutos !== undefined && !(Number.isInteger(Number(b.auth_code_minutos)) && b.auth_code_minutos >= 1 && b.auth_code_minutos <= 1440)) {
    throw new HttpError(400, 'La validez del código debe estar entre 1 y 1440 minutos');
  }
  await withTransaction(async (conn) => {
    const [[before]] = await conn.query(`SELECT ${FIELDS.join(', ')} FROM complexes WHERE id = ? FOR UPDATE`, [req.complexId]);
    const after = {
      inventory_rotation_method: b.inventory_rotation_method ?? before.inventory_rotation_method,
      bloquear_productos_vencidos: b.bloquear_productos_vencidos === undefined ? before.bloquear_productos_vencidos : Number(Boolean(b.bloquear_productos_vencidos)),
      auth_code_minutos: b.auth_code_minutos === undefined ? before.auth_code_minutos : Number(b.auth_code_minutos),
    };
    await conn.query('UPDATE complexes SET inventory_rotation_method = ?, bloquear_productos_vencidos = ?, auth_code_minutos = ? WHERE id = ?',
      [after.inventory_rotation_method, after.bloquear_productos_vencidos, after.auth_code_minutos, req.complexId]);
    await auditChange(conn, req, { entidad: 'configuracion_logistica', entidadId: req.complexId, before, after });
  });
  invalidate(`complex:${req.complexId}:`);
  res.json({ ok: true });
}
