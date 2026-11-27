import { query, withTransaction } from '../config/db.js';
import { HttpError } from '../utils/http.js';
import { audit } from '../services/audit.js';
import { emitTransferEvent } from '../services/events.js';
import { RETURNABLE_STATES, createReturn } from '../services/returns.js';
import { applySearch } from '../utils/search.js';
import { cleanText } from '../utils/text.js';

/** PUNTO_VENTA: only its PV. Depot: the requested one (or all). */
const ownPos = (req) => (req.user.rol === 'PUNTO_VENTA' ? req.user.point_of_sale_id : null);

// ------------------------------------------------------------------ re-entries

/** POST /returns — creates a re-entry (ARTICULO or REPOSICION). See services/returns.js. */
export async function create(req, res) {
  const out = await withTransaction((conn) => createReturn(conn, req, req.body));
  if (out.transfer_id) emitTransferEvent(req.complexId, { type: 'status', id: out.transfer_id, estado: out.transfer_estado, point_of_sale_id: out.point_of_sale_id });
  res.status(201).json(out);
}

/**
 * GET /returns — history. Filters: ?desde= &hasta= &point_of_sale_id= &product_id= &user_id= &modalidad= &q= (number, product, SKU, PV, user, reason).
 * A product search returns the re-entries that contain it.
 */
export async function list(req, res) {
  const where = ['r.complex_id = ?'];
  const params = [req.complexId];
  const q = req.query;
  const pos = ownPos(req) || (q.point_of_sale_id ? Number(q.point_of_sale_id) : null);
  if (pos) { where.push('r.point_of_sale_id = ?'); params.push(pos); }
  if (q.desde) { where.push('r.created_at >= ?'); params.push(q.desde); }
  if (q.hasta) { where.push('r.created_at < ? + INTERVAL 1 DAY'); params.push(q.hasta); }
  if (q.user_id) { where.push('r.user_id = ?'); params.push(Number(q.user_id)); }
  if (q.modalidad) { where.push('r.modalidad = ?'); params.push(q.modalidad === 'REPOSICION' ? 'REPOSICION' : 'ARTICULO'); }
  if (q.product_id) { where.push('EXISTS (SELECT 1 FROM product_return_items i WHERE i.return_id = r.id AND i.product_id = ?)'); params.push(Number(q.product_id)); }
  const s = applySearch(where, params, q.q, ['r.numero', 'pos.nombre', 'u.nombre', 'rr.nombre', 'prod.productos']);
  res.json(await query(
    `SELECT r.id, r.numero, r.modalidad, r.created_at, r.unidades, r.observaciones,
            r.point_of_sale_id, pos.codigo AS pos_codigo, pos.nombre AS punto_venta,
            r.transfer_id, t.numero AS transferencia, rr.nombre AS motivo, u.nombre AS usuario, c.nombre AS deposito,
            prod.items, prod.productos
       FROM product_returns r
       JOIN points_of_sale pos ON pos.id = r.point_of_sale_id
       JOIN return_reasons rr ON rr.id = r.reason_id
       JOIN users u ON u.id = r.user_id
       JOIN complexes c ON c.id = r.complex_id
       LEFT JOIN transfers t ON t.id = r.transfer_id
       JOIN (SELECT i.return_id, COUNT(*) AS items,
                    SUBSTRING(GROUP_CONCAT(CONCAT(p.nombre_producto, ' ×', i.cantidad) ORDER BY p.nombre_producto SEPARATOR ' · '), 1, 300) AS productos
               FROM product_return_items i JOIN products p ON p.id = i.product_id GROUP BY i.return_id) prod ON prod.return_id = r.id
      WHERE ${where.join(' AND ')}
      ORDER BY ${s.orderBy}r.id DESC LIMIT 300`,
    [...params, ...s.orderParams]));
}

/** GET /returns/:id — header + lines (with destination batch/location) + movements. */
export async function detail(req, res) {
  const [r] = await query(
    `SELECT r.*, pos.codigo AS pos_codigo, pos.nombre AS punto_venta, t.numero AS transferencia, rr.nombre AS motivo, u.nombre AS usuario
       FROM product_returns r JOIN points_of_sale pos ON pos.id = r.point_of_sale_id JOIN return_reasons rr ON rr.id = r.reason_id
       JOIN users u ON u.id = r.user_id LEFT JOIN transfers t ON t.id = r.transfer_id
      WHERE r.id = ? AND r.complex_id = ?`, [req.params.id, req.complexId]);
  if (!r || (ownPos(req) && r.point_of_sale_id !== ownPos(req))) throw new HttpError(404, 'Reingreso no encontrado');
  const [items, movimientos] = await Promise.all([
    query(
      `SELECT i.product_id, i.cantidad, p.sku, p.nombre_producto, p.unidad_medida, b.numero_lote, sl.codigo AS ubicacion
         FROM product_return_items i JOIN products p ON p.id = i.product_id
         JOIN inventory_batches b ON b.id = i.batch_id JOIN storage_locations sl ON sl.id = i.location_id
        WHERE i.return_id = ? ORDER BY p.nombre_producto`, [r.id]),
    query(
      `SELECT m.id, m.tipo, m.product_id, m.cantidad, m.point_of_sale_id, m.created_at, b.numero_lote, sl.codigo AS ubicacion
         FROM stock_movements m LEFT JOIN inventory_batches b ON b.id = m.batch_id LEFT JOIN storage_locations sl ON sl.id = m.location_id
        WHERE m.return_id = ? ORDER BY m.id`, [r.id]),
  ]);
  res.json({ ...r, items, movimientos });
}

/**
 * GET /returns/returnable-transfers?point_of_sale_id= — received replenishments/orders with units still returnable,
 * with each line's limit: min(received − returned, current PV stock).
 */
export async function returnableTransfers(req, res) {
  const pos = ownPos(req) || Number(req.query.point_of_sale_id);
  if (!pos) throw new HttpError(400, 'point_of_sale_id requerido');
  const lines = await query(
    `SELECT t.id AS transfer_id, t.numero, t.tipo_origen, t.estado, t.fecha_recepcion,
            ti.id AS transfer_item_id, ti.product_id, p.sku, p.nombre_producto, p.unidad_medida,
            COALESCE(ti.cantidad_despachada, 0) AS enviada, COALESCE(ti.cantidad_recibida, 0) AS recibida, ti.cantidad_devuelta AS devuelta,
            COALESCE(ps.stock_actual, 0) AS stock_pv,
            LEAST(COALESCE(ti.cantidad_recibida, 0) - ti.cantidad_devuelta, COALESCE(ps.stock_actual, 0)) AS maximo
       FROM transfers t
       JOIN transfer_items ti ON ti.transfer_id = t.id
       JOIN products p ON p.id = ti.product_id
       LEFT JOIN pos_stock ps ON ps.point_of_sale_id = t.point_of_sale_id AND ps.product_id = ti.product_id
      WHERE t.complex_id = ? AND t.point_of_sale_id = ? AND t.estado IN (?)
        AND t.id IN (SELECT transfer_id FROM transfer_items WHERE COALESCE(cantidad_recibida, 0) > cantidad_devuelta)
      ORDER BY t.fecha_recepcion DESC, t.id DESC, p.nombre_producto
      LIMIT 3000`, [req.complexId, pos, RETURNABLE_STATES]);
  const byTransfer = new Map();
  for (const l of lines) {
    if (!byTransfer.has(l.transfer_id)) {
      byTransfer.set(l.transfer_id, { id: l.transfer_id, numero: l.numero, tipo_origen: l.tipo_origen, estado: l.estado, fecha_recepcion: l.fecha_recepcion, lineas: [] });
    }
    const { transfer_id: _t, numero: _n, tipo_origen: _o, estado: _e, fecha_recepcion: _f, ...line } = l;
    byTransfer.get(l.transfer_id).lineas.push({ ...line, maximo: Math.max(0, line.maximo) });
  }
  res.json([...byTransfer.values()]);
}

// ------------------------------------------------------------------ reasons (configurable)

/** GET /return-reasons — active ones (system + own). ?todos=1 also inactive ones (for whoever configures them). */
export async function listReasons(req, res) {
  const all = req.query.todos === '1';
  res.json(await query(
    `SELECT id, complex_id, codigo, nombre, requiere_observacion, activo, orden, (complex_id IS NULL) AS sistema
       FROM return_reasons WHERE (complex_id IS NULL OR complex_id = ?) ${all ? '' : 'AND activo = 1'}
      ORDER BY orden, nombre`, [req.complexId]));
}

function reasonBody(body) {
  const nombre = cleanText(body?.nombre).slice(0, 80);
  if (!nombre) throw new HttpError(400, 'Indique el nombre del motivo');
  return { nombre, requiere_observacion: body?.requiere_observacion ? 1 : 0, orden: Number.isInteger(Number(body?.orden)) ? Number(body.orden) : 100 };
}

/** POST /return-reasons — complex-specific reason (the code is derived from the name). */
export async function createReason(req, res) {
  const b = reasonBody(req.body);
  const codigo = b.nombre.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30) || 'MOTIVO';
  const id = await withTransaction(async (conn) => {
    const [r] = await conn.query('INSERT INTO return_reasons (complex_id, codigo, nombre, requiere_observacion, orden) VALUES (?,?,?,?,?)',
      [req.complexId, codigo, b.nombre, b.requiere_observacion, b.orden]);
    await audit(conn, req, { entidad: 'return_reason', entidadId: r.insertId, accion: 'ALTA', valorNuevo: { codigo, ...b } });
    return r.insertId;
  });
  res.status(201).json({ id, codigo });
}

/** PUT /return-reasons/:id — edits/deactivates a reason of the complex itself (system reasons cannot be changed). */
export async function updateReason(req, res) {
  await withTransaction(async (conn) => {
    const [[r]] = await conn.query('SELECT * FROM return_reasons WHERE id = ? AND complex_id = ? FOR UPDATE', [req.params.id, req.complexId]);
    if (!r) throw new HttpError(404, 'Motivo no encontrado (los motivos del sistema no se modifican)');
    const b = { ...reasonBody({ ...r, ...req.body }), activo: req.body?.activo === undefined ? r.activo : (req.body.activo ? 1 : 0) };
    await conn.query('UPDATE return_reasons SET nombre = ?, requiere_observacion = ?, orden = ?, activo = ? WHERE id = ?',
      [b.nombre, b.requiere_observacion, b.orden, b.activo, r.id]);
    await audit(conn, req, { entidad: 'return_reason', entidadId: r.id, accion: 'MODIFICACION',
      valorAnterior: { nombre: r.nombre, requiere_observacion: r.requiere_observacion, orden: r.orden, activo: r.activo }, valorNuevo: b });
  });
  res.json({ ok: true });
}
