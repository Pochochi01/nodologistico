import { HttpError } from '../utils/http.js';

/**
 * Servicio central de stock. ÚNICO punto que modifica cantidades:
 *  - Depósito: batch_locations.cantidad (stock real por lote × ubicación) y
 *              inventory_batches.stock_fisico (total cacheado del lote, actualizado en la misma transacción — decisión D2).
 *  - Punto de venta: pos_stock.stock_actual.
 * Cada variación registra stock_movements. Todas las funciones requieren una transacción (withTransaction).
 */

/**
 * Subconsulta de disponible por producto, coherente con lo que `takeFromDepot` puede retirar:
 * ubicaciones habilitadas/activas, filas no borradas y vencidos excluidos si el complejo los bloquea.
 * Uso: LEFT JOIN (${AVAILABLE_STOCK_SQL}) dep ON dep.product_id = …
 */
export const AVAILABLE_STOCK_SQL = `
  SELECT b.product_id, SUM(bl.cantidad - bl.cantidad_reservada) AS disponible
    FROM batch_locations bl
    JOIN inventory_batches b ON b.id = bl.batch_id
    JOIN storage_locations sl ON sl.id = bl.location_id
    JOIN complexes c ON c.id = sl.complex_id
   WHERE bl.deleted_at IS NULL AND bl.cantidad > bl.cantidad_reservada
     AND sl.deleted_at IS NULL AND sl.activo = 1 AND sl.estado_operativo = 'HABILITADA'
     AND (c.bloquear_productos_vencidos = 0 OR b.fecha_vencimiento IS NULL OR b.fecha_vencimiento >= CURDATE())
   GROUP BY b.product_id`;

/**
 * Igual que AVAILABLE_STOCK_SQL pero acotado a un complejo (no agrega lotes de otros tenants).
 * Parámetro: [complexId]. Preferir esta variante en listados completos (catálogos, sugerencias, dashboards).
 */
export const AVAILABLE_STOCK_BY_COMPLEX_SQL = AVAILABLE_STOCK_SQL.replace('WHERE bl.deleted_at IS NULL', 'WHERE sl.complex_id = ? AND bl.deleted_at IS NULL');

/** Política logística del complejo. */
export async function getPolicy(conn, complexId) {
  const [[c]] = await conn.query(
    'SELECT inventory_rotation_method AS metodo, bloquear_productos_vencidos AS bloquear FROM complexes WHERE id = ?', [complexId]);
  if (!c) throw new HttpError(404, 'Complejo no encontrado');
  return { metodo: c.metodo, bloquearVencidos: Boolean(c.bloquear) };
}

/** ORDER BY según política (Módulos 4 y 5). Recorrido físico (pasillo→módulo→nivel→posición) como último criterio. */
const ROUTE = 'sl.pasillo, sl.modulo, sl.nivel, sl.posicion';
export const ROTATION_ORDER = {
  FEFO: `b.fecha_vencimiento IS NULL, b.fecha_vencimiento ASC, bl.fecha_ingreso ASC, ${ROUTE}, bl.id`,
  FIFO: `bl.fecha_ingreso ASC, b.created_at ASC, ${ROUTE}, bl.id`,
};

/**
 * Plan de retiro según la política FIFO/FEFO (multilote / multiubicación) sobre stock LIBRE (cantidad − reservada).
 * Con `lock: true` bloquea las filas (FOR UPDATE) para aplicarlo dentro de la transacción; sin lock sirve de vista previa.
 * `excludeLocationId` excluye una ubicación (p. ej. el destino de un reabastecimiento).
 * @returns {Promise<{ plan: Array<{bl_id,batch_id,location_id,cantidad,numero_lote,codigo,fecha_vencimiento}>, faltante: number }>}
 */
export async function planFromDepot(conn, { complexId, productId, cantidad, policy, lock = false, excludeLocationId = null }) {
  const pol = policy || await getPolicy(conn, complexId);
  const [rows] = await conn.query(
    `SELECT bl.id, bl.batch_id, bl.location_id, bl.cantidad - bl.cantidad_reservada AS libre,
            b.numero_lote, b.fecha_vencimiento, sl.codigo
       FROM batch_locations bl
       JOIN inventory_batches b ON b.id = bl.batch_id
       JOIN storage_locations sl ON sl.id = bl.location_id
      WHERE b.product_id = ? AND sl.complex_id = ? AND bl.cantidad > bl.cantidad_reservada AND bl.deleted_at IS NULL
        AND sl.deleted_at IS NULL AND sl.activo = 1 AND sl.estado_operativo = 'HABILITADA'
        ${excludeLocationId ? 'AND sl.id <> ?' : ''}
        ${pol.bloquearVencidos ? 'AND (b.fecha_vencimiento IS NULL OR b.fecha_vencimiento >= CURDATE())' : ''}
      ORDER BY ${ROTATION_ORDER[pol.metodo]}
      ${lock ? 'FOR UPDATE' : ''}`,
    excludeLocationId ? [productId, complexId, excludeLocationId] : [productId, complexId],
  );
  const plan = [];
  let pendiente = cantidad;
  for (const r of rows) {
    if (pendiente === 0) break;
    const toma = Math.min(pendiente, r.libre);
    plan.push({ bl_id: r.id, batch_id: r.batch_id, location_id: r.location_id, cantidad: toma,
      numero_lote: r.numero_lote, codigo: r.codigo, fecha_vencimiento: r.fecha_vencimiento });
    pendiente -= toma;
  }
  return { plan, faltante: pendiente };
}

const insufficient = (label, productId, faltante) =>
  new HttpError(409, `Stock insuficiente en depósito para ${label || `producto ${productId}`}: faltan ${faltante}`);

/** Retira stock libre del depósito (despachos a PV, sin reserva previa). 409 si no alcanza. */
export async function takeFromDepot(conn, { complexId, productId, cantidad, label, policy }) {
  const { plan, faltante } = await planFromDepot(conn, { complexId, productId, cantidad, policy, lock: true });
  if (faltante > 0) throw insufficient(label, productId, faltante);
  for (const t of plan) {
    // Segunda barrera contra stock negativo o tomar lo reservado bajo concurrencia
    const [r] = await conn.query('UPDATE batch_locations SET cantidad = cantidad - ? WHERE id = ? AND cantidad - cantidad_reservada >= ?', [t.cantidad, t.bl_id, t.cantidad]);
    if (!r.affectedRows) throw new HttpError(409, 'El stock cambió durante la operación, reintente');
    await conn.query('UPDATE inventory_batches SET stock_fisico = stock_fisico - ? WHERE id = ?', [t.cantidad, t.batch_id]);
  }
  return plan;
}

/** Reserva stock libre (pedido aprobado): sigue físicamente en la ubicación pero deja de estar disponible. */
export async function reserveFromDepot(conn, { complexId, productId, cantidad, label, policy }) {
  const { plan, faltante } = await planFromDepot(conn, { complexId, productId, cantidad, policy, lock: true });
  if (faltante > 0) throw insufficient(label, productId, faltante);
  for (const t of plan) {
    const [r] = await conn.query('UPDATE batch_locations SET cantidad_reservada = cantidad_reservada + ? WHERE id = ? AND cantidad - cantidad_reservada >= ?', [t.cantidad, t.bl_id, t.cantidad]);
    if (!r.affectedRows) throw new HttpError(409, 'El stock cambió durante la operación, reintente');
  }
  return plan;
}

/** Convierte una reserva en salida física (expedición). */
export async function consumeReservation(conn, { batchId, locationId, cantidad }) {
  const [r] = await conn.query(
    `UPDATE batch_locations SET cantidad = cantidad - ?, cantidad_reservada = cantidad_reservada - ?
      WHERE batch_id = ? AND location_id = ? AND cantidad_reservada >= ? AND cantidad >= ?`,
    [cantidad, cantidad, batchId, locationId, cantidad, cantidad]);
  if (!r.affectedRows) throw new HttpError(409, 'La reserva no coincide con el stock de la ubicación');
  await conn.query('UPDATE inventory_batches SET stock_fisico = stock_fisico - ? WHERE id = ?', [cantidad, batchId]);
}

/** Libera una reserva (cancelación): el stock vuelve a estar disponible. */
export async function releaseReservation(conn, { batchId, locationId, cantidad }) {
  const [r] = await conn.query(
    'UPDATE batch_locations SET cantidad_reservada = cantidad_reservada - ? WHERE batch_id = ? AND location_id = ? AND cantidad_reservada >= ?',
    [cantidad, batchId, locationId, cantidad]);
  if (!r.affectedRows) throw new HttpError(409, 'La reserva a liberar no existe');
}

/** Valida que la ubicación pertenezca al complejo, esté operativa y tenga capacidad. Bloquea la fila de la ubicación. */
export async function assertLocationAccepts(conn, { complexId, locationId, cantidad }) {
  const [[loc]] = await conn.query(
    `SELECT id, codigo, capacidad, estado_operativo, activo, deleted_at FROM storage_locations
      WHERE id = ? AND complex_id = ? FOR UPDATE`, [locationId, complexId]);
  if (!loc || loc.deleted_at) throw new HttpError(404, 'Ubicación no encontrada en este complejo');
  if (!loc.activo || loc.estado_operativo !== 'HABILITADA') {
    throw new HttpError(422, `La ubicación ${loc.codigo} no está habilitada (${loc.activo ? loc.estado_operativo : 'INACTIVA'})`);
  }
  if (loc.capacidad !== null && cantidad > 0) {
    const [[occ]] = await conn.query('SELECT COALESCE(SUM(cantidad),0) AS ocupado FROM batch_locations WHERE location_id = ? AND deleted_at IS NULL', [locationId]);
    if (Number(occ.ocupado) + cantidad > loc.capacidad) {
      throw new HttpError(422, `La ubicación ${loc.codigo} excede su capacidad (${occ.ocupado}/${loc.capacidad}, intenta sumar ${cantidad})`);
    }
  }
  return loc;
}

/** Ingresa stock de un lote a una ubicación (recepción, reubicación destino). */
export async function addToDepot(conn, { complexId, batchId, locationId, cantidad }) {
  await assertLocationAccepts(conn, { complexId, locationId, cantidad });
  await conn.query(
    `INSERT INTO batch_locations (batch_id, location_id, cantidad) VALUES (?,?,?)
     ON DUPLICATE KEY UPDATE cantidad = cantidad + VALUES(cantidad), deleted_at = NULL`,
    [batchId, locationId, cantidad]);
  await conn.query('UPDATE inventory_batches SET stock_fisico = stock_fisico + ? WHERE id = ?', [cantidad, batchId]);
}

/** Fija la cantidad contada de un lote en una ubicación (ajuste). Devuelve el delta aplicado. */
export async function setDepotQuantity(conn, { blId, complexId, nuevo }) {
  const [[bl]] = await conn.query(
    `SELECT bl.id, bl.batch_id, bl.location_id, bl.cantidad, bl.cantidad_reservada, b.product_id FROM batch_locations bl
       JOIN inventory_batches b ON b.id = bl.batch_id JOIN storage_locations sl ON sl.id = bl.location_id
      WHERE bl.id = ? AND sl.complex_id = ? AND bl.deleted_at IS NULL FOR UPDATE`, [blId, complexId]);
  if (!bl) throw new HttpError(404, 'Stock en ubicación no encontrado');
  if (nuevo < bl.cantidad_reservada) {
    throw new HttpError(409, `Hay ${bl.cantidad_reservada} unidades reservadas para pedidos en esta ubicación; el conteo no puede ser menor`);
  }
  const delta = nuevo - bl.cantidad;
  if (delta > 0) await assertLocationAccepts(conn, { complexId, locationId: bl.location_id, cantidad: delta });
  await conn.query('UPDATE batch_locations SET cantidad = ? WHERE id = ?', [nuevo, bl.id]);
  await conn.query('UPDATE inventory_batches SET stock_fisico = stock_fisico + ? WHERE id = ?', [delta, bl.batch_id]);
  return { ...bl, delta };
}

/** Mueve stock de un lote entre ubicaciones del depósito (el total del lote no cambia). */
export async function moveBetweenLocations(conn, { complexId, blId, toLocationId, cantidad }) {
  const [[bl]] = await conn.query(
    `SELECT bl.id, bl.batch_id, bl.location_id, bl.cantidad, bl.cantidad_reservada, b.product_id FROM batch_locations bl
       JOIN inventory_batches b ON b.id = bl.batch_id JOIN storage_locations sl ON sl.id = bl.location_id
      WHERE bl.id = ? AND sl.complex_id = ? AND bl.deleted_at IS NULL FOR UPDATE`, [blId, complexId]);
  if (!bl) throw new HttpError(404, 'Stock en ubicación no encontrado');
  const libre = bl.cantidad - bl.cantidad_reservada;
  if (cantidad > libre) throw new HttpError(409, `Solo hay ${libre} unidades libres en el origen (${bl.cantidad_reservada} reservadas)`);
  if (bl.location_id === Number(toLocationId)) throw new HttpError(400, 'La ubicación destino es la misma que el origen');
  await assertLocationAccepts(conn, { complexId, locationId: toLocationId, cantidad });
  await conn.query('UPDATE batch_locations SET cantidad = cantidad - ? WHERE id = ?', [cantidad, bl.id]);
  await conn.query(
    `INSERT INTO batch_locations (batch_id, location_id, cantidad) VALUES (?,?,?)
     ON DUPLICATE KEY UPDATE cantidad = cantidad + VALUES(cantidad), deleted_at = NULL`, [bl.batch_id, toLocationId, cantidad]);
  return bl;
}

/** Suma stock a un punto de venta (crea la fila si no existe). */
export async function addToPos(conn, { posId, productId, cantidad }) {
  await conn.query(
    `INSERT INTO pos_stock (point_of_sale_id, product_id, stock_actual, asignado) VALUES (?,?,?,1)
     ON DUPLICATE KEY UPDATE stock_actual = stock_actual + VALUES(stock_actual), asignado = 1`,
    [posId, productId, cantidad],
  );
}

/**
 * Inserta movimientos en lote (un solo INSERT multi-fila).
 * mov: { tipo, product_id, cantidad(±), point_of_sale_id?, batch_id?, location_id?, reception_id?, order_id?, transfer_id?, return_id?, observacion? }
 */
export async function recordMovements(conn, { complexId, userId }, movs) {
  const rows = movs.filter((m) => m.cantidad !== 0).map((m) => [
    complexId, m.tipo, m.product_id, m.point_of_sale_id ?? null, m.batch_id ?? null, m.location_id ?? null, m.cantidad,
    m.reception_id ?? null, m.order_id ?? null, m.transfer_id ?? null, m.task_id ?? null, m.sale_id ?? null, m.return_id ?? null, userId ?? null, m.observacion ?? null,
  ]);
  if (!rows.length) return;
  await conn.query(
    `INSERT INTO stock_movements
       (complex_id, tipo, product_id, point_of_sale_id, batch_id, location_id, cantidad, reception_id, order_id, transfer_id, task_id, sale_id, return_id, user_id, observacion)
     VALUES ?`,
    [rows],
  );
}
