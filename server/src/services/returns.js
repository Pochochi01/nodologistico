import { HttpError } from '../utils/http.js';
import { can } from '../middleware/permissions.js';
import { addToDepot, recordMovements } from './stock.js';
import { audit } from './audit.js';
import { findDedicatedSlots } from './dedicatedSlots.js';

/**
 * GOODS RE-ENTRY  Point of sale → Depot (reverse flow of the transfers).
 *
 *  ARTICULO    free selection of products from the PV stock (limit: PV stock).
 *  REPOSICION  against a received replenishment/order (limit: received − already returned per line, and PV stock).
 *              Updates transfer_items.cantidad_devuelta and the state: PARCIALMENTE_DEVUELTO / DEVUELTO
 *              (a CERRADO transfer stays CERRADO: it is final, only the quantities are recorded).
 *
 * Effect (one transaction): − PV stock (guarded update: never negative) · + depot stock in a batch/location
 * · two movements per product (PV out, depot in) with return_id · audit_log · history in product_returns.
 *
 * Depot destination per product (batch + location), in this order:
 *   batch:    the one dispatched in that replenishment (REPOSICION) or the last one dispatched to that PV
 *             (ARTICULO); otherwise the most recent batch of the product with a location in the depot.
 *   location: the one given by the depot user (inventario.gestionar) · the product's dedicated slot · the
 *             location the batch came from · otherwise 422 (the depot must specify it).
 */

const RETURNABLE_STATES = ['RECIBIDO', 'PARCIALMENTE_DEVUELTO', 'CERRADO'];
export { RETURNABLE_STATES };

/** Normalizes and validates the lines: [{product_id, cantidad}] with integer quantities > 0 and no repeats. */
function normalizeItems(raw) {
  if (!Array.isArray(raw) || !raw.length) throw new HttpError(400, 'Indique al menos un producto a reingresar');
  if (raw.length > 500) throw new HttpError(400, 'Demasiados productos en un solo reingreso');
  const seen = new Set();
  return raw.map((i) => {
    const product_id = Number(i?.product_id);
    const cantidad = Number(i?.cantidad);
    if (!Number.isInteger(product_id) || product_id <= 0) throw new HttpError(400, 'Producto inválido');
    if (!Number.isInteger(cantidad) || cantidad <= 0) throw new HttpError(400, 'Las cantidades deben ser enteros mayores a 0');
    if (seen.has(product_id)) throw new HttpError(400, 'Producto repetido en el reingreso');
    seen.add(product_id);
    return { product_id, cantidad };
  }).filter((i) => i.cantidad > 0);
}

/** Active reason visible to the complex (its own or a system one). */
async function resolveReason(conn, complexId, reasonId, observaciones) {
  const [[r]] = await conn.query(
    'SELECT id, codigo, nombre, requiere_observacion FROM return_reasons WHERE id = ? AND activo = 1 AND (complex_id IS NULL OR complex_id = ?)',
    [Number(reasonId) || 0, complexId]);
  if (!r) throw new HttpError(400, 'Seleccione un motivo de reingreso válido');
  if (r.requiere_observacion && !observaciones) throw new HttpError(400, `El motivo "${r.nombre}" requiere observaciones`);
  return r;
}

/** Depot batch and location for each product (see the rule at the top). Few queries: by product set. */
async function resolveDestinations(conn, req, { complexId, posId, transferId, productIds, locationId }) {
  // Last batch dispatched (the depot's negative movement of the dispatch) per product
  const [sent] = await conn.query(
    `SELECT x.product_id, x.batch_id, x.location_id FROM (
       SELECT m.product_id, m.batch_id, m.location_id, ROW_NUMBER() OVER (PARTITION BY m.product_id ORDER BY m.id DESC) AS rn
         FROM stock_movements m JOIN transfers t ON t.id = m.transfer_id
        WHERE m.complex_id = ? AND m.point_of_sale_id IS NULL AND m.cantidad < 0 AND m.batch_id IS NOT NULL
          AND m.product_id IN (?) AND ${transferId ? 't.id = ?' : 't.point_of_sale_id = ?'}) x WHERE x.rn = 1`,
    [complexId, productIds, transferId || posId]);
  const byProduct = new Map(sent.map((r) => [r.product_id, r]));
  const missing = productIds.filter((id) => !byProduct.has(id));
  if (missing.length) {
    // Fallback: the most recent batch of the product with a location in this depot
    const [latest] = await conn.query(
      `SELECT x.product_id, x.batch_id, x.location_id FROM (
         SELECT b.product_id, b.id AS batch_id, bl.location_id,
                ROW_NUMBER() OVER (PARTITION BY b.product_id ORDER BY b.created_at DESC, b.id DESC, bl.updated_at DESC) AS rn
           FROM inventory_batches b JOIN batch_locations bl ON bl.batch_id = b.id JOIN storage_locations sl ON sl.id = bl.location_id
          WHERE sl.complex_id = ? AND b.product_id IN (?)) x WHERE x.rn = 1`, [complexId, missing]);
    latest.forEach((r) => byProduct.set(r.product_id, r));
  }
  const sinLote = productIds.filter((id) => !byProduct.has(id));
  if (sinLote.length) throw new HttpError(422, 'Hay productos sin lotes en el depósito: regístrelos primero con una recepción', { productIds: sinLote });

  const explicit = locationId && can(req.user, 'inventario.gestionar') ? Number(locationId) : null;
  const slots = explicit ? new Map() : await findDedicatedSlots(conn, complexId, productIds);
  const [locs] = await conn.query(
    `SELECT id FROM storage_locations WHERE complex_id = ? AND id IN (?) AND deleted_at IS NULL AND activo = 1 AND estado_operativo = 'HABILITADA'`,
    [complexId, [...new Set([...byProduct.values()].map((r) => r.location_id))]]);
  const usable = new Set(locs.map((l) => l.id));
  const out = new Map();
  const sinUbicacion = [];
  for (const id of productIds) {
    const d = byProduct.get(id);
    const slot = slots.get(id);
    const location = explicit || (slot?.estado === 'ASIGNADO' ? slot.slot.id : null) || (usable.has(d.location_id) ? d.location_id : null);
    if (!location) sinUbicacion.push(id); else out.set(id, { batch_id: d.batch_id, location_id: location });
  }
  if (sinUbicacion.length) {
    throw new HttpError(422, 'No hay una ubicación habilitada para recibir algunos productos: el depósito debe indicar la ubicación destino', { productIds: sinUbicacion });
  }
  return out;
}

/**
 * Creates a re-entry. body: { modalidad, point_of_sale_id?, transfer_id?, reason_id, observaciones?, location_id?, items:[{product_id, cantidad}] }
 * PUNTO_VENTA users: always their own PV. Returns { id, numero, unidades, transfer_estado? }.
 */
export async function createReturn(conn, req, body) {
  const isPv = req.user.rol === 'PUNTO_VENTA';
  const complexId = req.complexId;
  const modalidad = body?.modalidad === 'REPOSICION' ? 'REPOSICION' : body?.modalidad === 'ARTICULO' ? 'ARTICULO' : null;
  if (!modalidad) throw new HttpError(400, 'Modalidad inválida (ARTICULO o REPOSICION)');
  const observaciones = body?.observaciones ? String(body.observaciones).trim().slice(0, 1000) : null;
  const items = normalizeItems(body?.items);
  const reason = await resolveReason(conn, complexId, body?.reason_id, observaciones);

  // Transfer (REPOSICION mode): locked, from this complex, from the PV, in a returnable state
  let transfer = null;
  let lines = new Map();
  let posId = isPv ? req.user.point_of_sale_id : Number(body?.point_of_sale_id);
  if (modalidad === 'REPOSICION') {
    [[transfer]] = await conn.query('SELECT id, numero, estado, point_of_sale_id FROM transfers WHERE id = ? AND complex_id = ? FOR UPDATE',
      [Number(body?.transfer_id) || 0, complexId]);
    if (!transfer || (isPv && transfer.point_of_sale_id !== posId)) throw new HttpError(404, 'Reposición no encontrada');
    if (!RETURNABLE_STATES.includes(transfer.estado)) throw new HttpError(409, `Solo se puede devolver mercadería ya recibida (estado actual: ${transfer.estado})`);
    posId = transfer.point_of_sale_id;
    const [rows] = await conn.query(
      `SELECT ti.id, ti.product_id, ti.cantidad_recibida, ti.cantidad_devuelta, p.nombre_producto
         FROM transfer_items ti JOIN products p ON p.id = ti.product_id WHERE ti.transfer_id = ? FOR UPDATE`, [transfer.id]);
    lines = new Map(rows.map((r) => [r.product_id, r]));
    for (const it of items) {
      const l = lines.get(it.product_id);
      if (!l) throw new HttpError(400, 'Hay productos que no pertenecen a la reposición seleccionada');
      const pendiente = (l.cantidad_recibida || 0) - l.cantidad_devuelta;
      if (it.cantidad > pendiente) {
        throw new HttpError(409, `${l.nombre_producto}: se recibieron ${l.cantidad_recibida || 0} y ya se devolvieron ${l.cantidad_devuelta}; máximo a devolver ${pendiente}`);
      }
    }
  }
  if (!posId) throw new HttpError(400, 'Seleccione el punto de venta de origen');
  const [[pos]] = await conn.query('SELECT id, codigo, nombre FROM points_of_sale WHERE id = ? AND complex_id = ?', [posId, complexId]);
  if (!pos) throw new HttpError(404, 'Punto de venta no encontrado');

  // PV stock: locked in product_id order (same order as sales → no deadlocks) and validated
  const ids = items.map((i) => i.product_id).sort((a, b) => a - b);
  const [stockRows] = await conn.query(
    `SELECT ps.product_id, ps.stock_actual, p.nombre_producto FROM pos_stock ps JOIN products p ON p.id = ps.product_id
      WHERE ps.point_of_sale_id = ? AND ps.product_id IN (?) AND p.complex_id = ? ORDER BY ps.product_id FOR UPDATE`, [posId, ids, complexId]);
  const stock = new Map(stockRows.map((r) => [r.product_id, r]));
  for (const it of items) {
    const s = stock.get(it.product_id);
    if (!s || s.stock_actual < it.cantidad) {
      throw new HttpError(409, `${s?.nombre_producto || `Producto ${it.product_id}`}: stock en el punto de venta ${s?.stock_actual || 0}, no se pueden reingresar ${it.cantidad}`);
    }
  }

  const dest = await resolveDestinations(conn, req, { complexId, posId, transferId: transfer?.id, productIds: ids, locationId: body?.location_id });
  const unidades = items.reduce((a, i) => a + i.cantidad, 0);

  const [r] = await conn.query(
    `INSERT INTO product_returns (complex_id, numero, modalidad, point_of_sale_id, transfer_id, reason_id, observaciones, user_id, unidades)
     VALUES (?, UUID_SHORT(), ?, ?, ?, ?, ?, ?, ?)`,
    [complexId, modalidad, posId, transfer?.id ?? null, reason.id, observaciones, req.user.id, unidades]);
  const numero = `RI-${String(r.insertId).padStart(6, '0')}`;
  await conn.query('UPDATE product_returns SET numero = ? WHERE id = ?', [numero, r.insertId]);

  const tipo = modalidad === 'REPOSICION' ? 'DEVOLUCION' : 'REINGRESO';
  const texto = `${numero} · ${reason.nombre}${transfer ? ` · ${transfer.numero}` : ''}${observaciones ? ` · ${observaciones}` : ''}`.slice(0, 255);
  const movs = [];
  const detalle = [];
  for (const it of items) {
    const d = dest.get(it.product_id);
    const [u] = await conn.query(
      'UPDATE pos_stock SET stock_actual = stock_actual - ? WHERE point_of_sale_id = ? AND product_id = ? AND stock_actual >= ?',
      [it.cantidad, posId, it.product_id, it.cantidad]);
    if (!u.affectedRows) throw new HttpError(409, 'El stock del punto de venta cambió durante la operación, reintente');
    await addToDepot(conn, { complexId, batchId: d.batch_id, locationId: d.location_id, cantidad: it.cantidad });
    const line = lines.get(it.product_id);
    if (line) await conn.query('UPDATE transfer_items SET cantidad_devuelta = cantidad_devuelta + ? WHERE id = ?', [it.cantidad, line.id]);
    await conn.query(
      'INSERT INTO product_return_items (return_id, product_id, cantidad, transfer_item_id, batch_id, location_id) VALUES (?,?,?,?,?,?)',
      [r.insertId, it.product_id, it.cantidad, line?.id ?? null, d.batch_id, d.location_id]);
    const base = { tipo, product_id: it.product_id, return_id: r.insertId, transfer_id: transfer?.id ?? null, observacion: `Reingreso ${texto}` };
    movs.push({ ...base, point_of_sale_id: posId, cantidad: -it.cantidad });
    movs.push({ ...base, batch_id: d.batch_id, location_id: d.location_id, cantidad: it.cantidad });
    detalle.push({ product_id: it.product_id, cantidad: it.cantidad, batch_id: d.batch_id, location_id: d.location_id });
  }
  await recordMovements(conn, { complexId, userId: req.user.id }, movs);

  // Automatic state of the replenishment based on what was returned
  let transferEstado = null;
  if (transfer) {
    const [[tot]] = await conn.query(
      'SELECT SUM(COALESCE(cantidad_recibida, 0)) AS recibida, SUM(cantidad_devuelta) AS devuelta FROM transfer_items WHERE transfer_id = ?', [transfer.id]);
    transferEstado = transfer.estado === 'CERRADO' ? 'CERRADO' : (Number(tot.devuelta) >= Number(tot.recibida) ? 'DEVUELTO' : 'PARCIALMENTE_DEVUELTO');
    if (transferEstado !== transfer.estado) await conn.query('UPDATE transfers SET estado = ? WHERE id = ?', [transferEstado, transfer.id]);
    await audit(conn, req, {
      entidad: 'transfer', entidadId: transfer.id, accion: 'DEVOLUCION', estadoAnterior: transfer.estado, estadoNuevo: transferEstado,
      detalle: { reingreso: numero, return_id: r.insertId, motivo: reason.nombre, items: detalle },
    });
  }
  await audit(conn, req, {
    entidad: 'product_return', entidadId: r.insertId, accion: 'REINGRESO',
    valorNuevo: { numero, modalidad, unidades, point_of_sale_id: posId, deposito_id: complexId, transfer_id: transfer?.id ?? null },
    detalle: { motivo: { id: reason.id, codigo: reason.codigo, nombre: reason.nombre }, observaciones, items: detalle },
  });
  return { id: r.insertId, numero, unidades, point_of_sale_id: posId, transfer_id: transfer?.id ?? null, transfer_estado: transferEstado };
}
