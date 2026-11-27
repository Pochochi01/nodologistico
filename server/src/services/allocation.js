import { consumeReservation, getPolicy, recordMovements, releaseReservation, reserveFromDepot } from './stock.js';
import { generateTasks } from './locationReplenishment.js';

/**
 * Ciclo de stock de un pedido de cliente (Módulos 6 y 7):
 *  APROBADO   → reserveOrder: genera la LISTA DE PICKING (lotes y ubicaciones según FIFO/FEFO, multilote/multiubicación)
 *               y RESERVA ese stock. Sigue en la estantería pero deja de estar disponible.
 *  EXPEDIDO   → shipOrder: convierte las reservas en salida física (EGRESO) y revisa los slots que quedaron bajo mínimo.
 *  CANCELADO  → releaseOrder: libera las reservas.
 * Las asignaciones previas a la migración 004 figuran como DESCONTADA (ya habían descontado stock) y se respetan.
 */
export async function reserveOrder(conn, { orderId, complexId }) {
  const policy = await getPolicy(conn, complexId);
  const [items] = await conn.query(
    `SELECT oi.id, oi.product_id, oi.cantidad_solicitada, p.nombre_producto
       FROM order_items oi JOIN products p ON p.id = oi.product_id WHERE oi.order_id = ? ORDER BY oi.product_id`,
    [orderId],
  );
  const rows = [];
  for (const item of items) {
    const plan = await reserveFromDepot(conn, { complexId, policy, productId: item.product_id, cantidad: item.cantidad_solicitada, label: item.nombre_producto });
    for (const t of plan) rows.push([item.id, t.batch_id, t.location_id, t.cantidad, 'RESERVADA']);
  }
  if (rows.length) await conn.query('INSERT INTO order_item_allocations (order_item_id, batch_id, location_id, cantidad, estado) VALUES ?', [rows]);
}

async function reservedAllocations(conn, orderId) {
  const [rows] = await conn.query(
    `SELECT a.id, a.batch_id, a.location_id, a.cantidad, oi.product_id FROM order_item_allocations a
       JOIN order_items oi ON oi.id = a.order_item_id WHERE oi.order_id = ? AND a.estado = 'RESERVADA' FOR UPDATE`, [orderId]);
  return rows;
}

export async function shipOrder(conn, { orderId, complexId, userId }) {
  const allocs = await reservedAllocations(conn, orderId);
  for (const a of allocs) await consumeReservation(conn, { batchId: a.batch_id, locationId: a.location_id, cantidad: a.cantidad });
  await recordMovements(conn, { complexId, userId }, allocs.map((a) => ({
    tipo: 'EGRESO', product_id: a.product_id, batch_id: a.batch_id, location_id: a.location_id, cantidad: -a.cantidad, order_id: orderId,
  })));
  if (allocs.length) {
    await conn.query(`UPDATE order_item_allocations SET estado = 'DESCONTADA' WHERE id IN (?)`, [allocs.map((a) => a.id)]);
    await generateTasks(conn, { complexId, userId, locationIds: [...new Set(allocs.map((a) => a.location_id))] });
  }
}

export async function releaseOrder(conn, { orderId }) {
  const allocs = await reservedAllocations(conn, orderId);
  for (const a of allocs) await releaseReservation(conn, { batchId: a.batch_id, locationId: a.location_id, cantidad: a.cantidad });
  if (allocs.length) await conn.query(`UPDATE order_item_allocations SET estado = 'LIBERADA' WHERE id IN (?)`, [allocs.map((a) => a.id)]);
  return allocs.length;
}
