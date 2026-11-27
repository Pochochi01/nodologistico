import { pool, query, withTransaction } from '../config/db.js';
import { HttpError, requireFields } from '../utils/http.js';
import { resolveUnitPrice } from '../services/pricing.js';
import { releaseOrder, reserveOrder, shipOrder } from '../services/allocation.js';
import { bus, emitOrderEvent } from '../services/events.js';
import { audit, listAudit } from '../services/audit.js';

const FLOW = { PENDIENTE: 'APROBADO', APROBADO: 'EN_PICKING', EN_PICKING: 'EXPEDIDO' };
// Qué rol puede ejecutar cada transición
const TRANSITION_ROLES = {
  APROBADO: ['ADMIN_COMPLEJO', 'SUPER_ADMIN'],
  EN_PICKING: ['ADMIN_COMPLEJO', 'SUPER_ADMIN', 'OPERARIO'],
  EXPEDIDO: ['ADMIN_COMPLEJO', 'SUPER_ADMIN', 'OPERARIO'],
};

export async function list(req, res) {
  const params = [req.complexId];
  let where = 'o.complex_id = ?';
  if (req.user.rol === 'CLIENTE') { where += ' AND o.cliente_id = ?'; params.push(req.user.id); }
  if (req.query.estado) { where += ' AND o.estado = ?'; params.push(req.query.estado); }
  res.json(await query(
    `SELECT o.id, o.estado, o.total, o.created_at, o.updated_at,
            u.nombre AS cliente, ca.razon_social, sc.nombre AS canal, sc.codigo AS canal_codigo,
            (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id = o.id) AS items
       FROM orders o
       JOIN users u ON u.id = o.cliente_id
       LEFT JOIN client_accounts ca ON ca.user_id = u.id
       JOIN sales_channels sc ON sc.id = o.sales_channel_id
      WHERE ${where} ORDER BY o.created_at DESC LIMIT 200`,
    params,
  ));
}

export async function detail(req, res) {
  const [order] = await query(
    `SELECT o.*, u.nombre AS cliente, ca.razon_social, ca.direccion_entrega, sc.nombre AS canal
       FROM orders o JOIN users u ON u.id = o.cliente_id
       LEFT JOIN client_accounts ca ON ca.user_id = u.id
       JOIN sales_channels sc ON sc.id = o.sales_channel_id
      WHERE o.id = ? AND o.complex_id = ?`,
    [req.params.id, req.complexId],
  );
  if (!order || (req.user.rol === 'CLIENTE' && order.cliente_id !== req.user.id)) throw new HttpError(404, 'Pedido no encontrado');
  order.items = await query(
    `SELECT oi.*, p.sku, p.nombre_producto, p.unidad_medida FROM order_items oi
       JOIN products p ON p.id = oi.product_id WHERE oi.order_id = ? ORDER BY p.nombre_producto`,
    [order.id],
  );
  const allocs = await query(
    `SELECT a.id, a.order_item_id, a.cantidad, a.pickeado, a.estado AS estado_reserva, b.numero_lote, b.fecha_vencimiento,
            sl.codigo AS ubicacion_rack, sl.pasillo, sl.modulo, sl.nivel, sl.posicion
       FROM order_item_allocations a JOIN inventory_batches b ON b.id = a.batch_id
       JOIN order_items oi ON oi.id = a.order_item_id
       LEFT JOIN storage_locations sl ON sl.id = a.location_id
      WHERE oi.order_id = ? AND a.estado <> 'LIBERADA' ORDER BY sl.pasillo, sl.modulo, sl.nivel, sl.posicion, a.id`,
    [order.id],
  );
  const byItem = {};
  for (const a of allocs) (byItem[a.order_item_id] ||= []).push(a);
  for (const it of order.items) it.asignaciones = byItem[it.id] || [];
  if (req.user.rol !== 'CLIENTE') order.auditoria = await listAudit(pool, { entidad: 'order', entidadId: order.id });
  res.json(order);
}

/** Cotiza sin persistir: devuelve precios por canal con descuentos por volumen aplicados. */
export async function quote(req, res) {
  const { channelId, items } = await resolveOrderContext(req);
  const conn = await pool.getConnection();
  try {
    const lines = [];
    for (const it of items) {
      const p = await resolveUnitPrice(conn, { complexId: req.complexId, channelId, productId: it.product_id, cantidad: it.cantidad });
      lines.push({ ...it, ...p, subtotal: round(p.precioUnitario * it.cantidad) });
    }
    res.json({ items: lines, total: round(lines.reduce((s, l) => s + l.subtotal, 0)) });
  } finally { conn.release(); }
}

/** Crea pedido. El precio SIEMPRE se calcula en servidor según canal del cliente. */
export async function create(req, res) {
  const { channelId, clienteId, items } = await resolveOrderContext(req);
  const id = await withTransaction(async (conn) => {
    const [r] = await conn.query(
      'INSERT INTO orders (complex_id, cliente_id, sales_channel_id) VALUES (?,?,?)',
      [req.complexId, clienteId, channelId],
    );
    const [valid] = await conn.query('SELECT id FROM products WHERE id IN (?) AND complex_id = ? AND activo = 1', [items.map((i) => i.product_id), req.complexId]);
    const validIds = new Set(valid.map((p) => p.id));
    const missing = items.find((i) => !validIds.has(i.product_id));
    if (missing) throw new HttpError(404, `Producto ${missing.product_id} no disponible`);
    let total = 0;
    const rows = [];
    for (const it of items) {
      const { precioUnitario } = await resolveUnitPrice(conn, { complexId: req.complexId, channelId, productId: it.product_id, cantidad: it.cantidad });
      const subtotal = round(precioUnitario * it.cantidad);
      total += subtotal;
      rows.push([r.insertId, it.product_id, it.cantidad, precioUnitario, subtotal]);
    }
    await conn.query('INSERT INTO order_items (order_id, product_id, cantidad_solicitada, precio_unitario, subtotal) VALUES ?', [rows]);
    await conn.query('UPDATE orders SET total = ? WHERE id = ?', [round(total), r.insertId]);
    await audit(conn, req, { entidad: 'order', entidadId: r.insertId, accion: 'CREACION', estadoNuevo: 'PENDIENTE', detalle: { total: round(total), items: items.length, origen: req.body.origen || 'PORTAL' } });
    if (req.body.origen === 'CATALOGO') {
      // Historial de pedidos del catálogo: canal INTERNO vinculado al pedido real
      const [[u]] = await conn.query('SELECT u.nombre, u.email, ca.razon_social FROM users u LEFT JOIN client_accounts ca ON ca.user_id = u.id WHERE u.id = ?', [clienteId]);
      const [cr] = await conn.query(
        `INSERT INTO catalog_requests (complex_id, canal, nombre, email, total_estimado, estado, order_id, user_id, ip) VALUES (?, 'INTERNO', ?, ?, ?, 'CONVERTIDO', ?, ?, ?)`,
        [req.complexId, u.razon_social || u.nombre, u.email, round(total), r.insertId, req.user.id, req.ip || null]);
      await conn.query('INSERT INTO catalog_request_items (request_id, product_id, cantidad, precio_unitario) VALUES ?', [rows.map((x) => [cr.insertId, x[1], x[2], x[3]])]);
    }
    return r.insertId;
  });
  emitOrderEvent(req.complexId, { type: 'created', id, cliente_id: clienteId });
  res.status(201).json({ id });
}

/**
 * Avanza el estado.
 *  APROBADO → genera la lista de picking y RESERVA el stock (FIFO/FEFO).
 *  EXPEDIDO → exige todas las posiciones confirmadas y convierte las reservas en EGRESO.
 */
export async function advance(req, res) {
  const id = Number(req.params.id);
  const next = await withTransaction(async (conn) => {
    const [[order]] = await conn.query('SELECT id, estado, cliente_id FROM orders WHERE id = ? AND complex_id = ? FOR UPDATE', [id, req.complexId]);
    if (!order) throw new HttpError(404, 'Pedido no encontrado');
    const target = FLOW[order.estado];
    if (!target) throw new HttpError(409, order.estado === 'CANCELADO' ? 'El pedido está cancelado' : 'El pedido ya fue expedido');
    if (req.body.estado && req.body.estado !== target) throw new HttpError(409, `Transición inválida: ${order.estado} → ${req.body.estado}`);
    if (!TRANSITION_ROLES[target].includes(req.user.rol)) throw new HttpError(403, 'Su rol no puede realizar esta transición');

    if (target === 'APROBADO') await reserveOrder(conn, { orderId: id, complexId: req.complexId });
    if (target === 'EXPEDIDO') {
      const [[p]] = await conn.query(
        `SELECT COUNT(*) AS pendientes FROM order_item_allocations a JOIN order_items oi ON oi.id = a.order_item_id
          WHERE oi.order_id = ? AND a.pickeado = 0 AND a.estado <> 'LIBERADA'`, [id]);
      if (p.pendientes > 0) throw new HttpError(409, `Faltan ${p.pendientes} posiciones por confirmar en picking`);
      await shipOrder(conn, { orderId: id, complexId: req.complexId, userId: req.user.id });
    }
    await conn.query('UPDATE orders SET estado = ? WHERE id = ?', [target, id]);
    await audit(conn, req, { entidad: 'order', entidadId: id, accion: 'CAMBIO_ESTADO', estadoAnterior: order.estado, estadoNuevo: target });
    return { estado: target, cliente_id: order.cliente_id };
  });
  emitOrderEvent(req.complexId, { type: 'status', id, estado: next.estado, cliente_id: next.cliente_id });
  res.json({ ok: true, estado: next.estado });
}

/** Cancela un pedido no expedido y libera sus reservas. body: { motivo } */
export async function cancel(req, res) {
  const id = Number(req.params.id);
  const motivo = String(req.body?.motivo || '').trim();
  if (!motivo) throw new HttpError(400, 'Indique el motivo de cancelación');
  const result = await withTransaction(async (conn) => {
    const [[order]] = await conn.query('SELECT id, estado, cliente_id FROM orders WHERE id = ? AND complex_id = ? FOR UPDATE', [id, req.complexId]);
    if (!order) throw new HttpError(404, 'Pedido no encontrado');
    if (['EXPEDIDO', 'CANCELADO'].includes(order.estado)) throw new HttpError(409, `No se puede cancelar un pedido ${order.estado.toLowerCase()}`);
    const liberadas = await releaseOrder(conn, { orderId: id });
    await conn.query(`UPDATE orders SET estado = 'CANCELADO' WHERE id = ?`, [id]);
    await audit(conn, req, { entidad: 'order', entidadId: id, accion: 'CANCELACION', estadoAnterior: order.estado, estadoNuevo: 'CANCELADO',
      detalle: { motivo, reservas_liberadas: liberadas } });
    return order;
  });
  emitOrderEvent(req.complexId, { type: 'status', id, estado: 'CANCELADO', cliente_id: result.cliente_id });
  res.json({ ok: true, estado: 'CANCELADO' });
}

/** Operario confirma (o desmarca) una posición de picking. */
export async function togglePick(req, res) {
  const r = await query(
    `UPDATE order_item_allocations a
       JOIN order_items oi ON oi.id = a.order_item_id
       JOIN orders o ON o.id = oi.order_id
        SET a.pickeado = ?
      WHERE a.id = ? AND o.id = ? AND o.complex_id = ? AND o.estado = 'EN_PICKING'`,
    [Number(Boolean(req.body.pickeado)), req.params.allocId, req.params.id, req.complexId],
  );
  if (!r.affectedRows) throw new HttpError(404, 'Posición no encontrada o pedido fuera de picking');
  emitOrderEvent(req.complexId, { type: 'pick', id: Number(req.params.id) });
  res.json({ ok: true });
}

/** Server-Sent Events del complejo (pedidos y transferencias). Montado en /orders/stream (compat) y /events/stream. */
export function stream(req, res) {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.flushHeaders();
  // Cada rol recibe solo lo suyo: CLIENTE sus pedidos, PUNTO_VENTA sus transferencias, staff todo.
  const channel = `complex:${req.complexId}`;
  const visible = (p) => {
    if (req.user.rol === 'CLIENTE') return p.entity === 'order' && p.cliente_id === req.user.id;
    if (req.user.rol === 'PUNTO_VENTA') return ['transfer', 'sale'].includes(p.entity) && (p.point_of_sale_id === undefined || p.point_of_sale_id === req.user.point_of_sale_id);
    return true;
  };
  const onEvent = (payload) => { if (visible(payload)) res.write(`data: ${JSON.stringify(payload)}\n\n`); };
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  bus.on(channel, onEvent);
  req.on('close', () => { clearInterval(ping); bus.off(channel, onEvent); });
}

async function resolveOrderContext(req) {
  requireFields(req.body, ['items']);
  const items = (req.body.items || [])
    .map((i) => ({ product_id: Number(i.product_id), cantidad: Number(i.cantidad) }))
    .filter((i) => i.product_id && i.cantidad !== 0);
  if (items.some((i) => !(i.cantidad > 0))) throw new HttpError(400, 'Las cantidades deben ser positivas');
  if (!items.length) throw new HttpError(400, 'El pedido no tiene ítems válidos');
  if (items.some((i) => !Number.isInteger(i.cantidad))) throw new HttpError(400, 'Las cantidades deben ser enteras');
  if (new Set(items.map((i) => i.product_id)).size !== items.length) throw new HttpError(400, 'Producto repetido en el pedido');

  const clienteId = req.user.rol === 'CLIENTE' ? req.user.id : Number(req.body.cliente_id);
  if (!clienteId) throw new HttpError(400, 'cliente_id requerido');
  const [acc] = await query(
    `SELECT ca.sales_channel_id FROM client_accounts ca JOIN users u ON u.id = ca.user_id
      WHERE u.id = ? AND u.complex_id = ? AND u.activo = 1`,
    [clienteId, req.complexId],
  );
  if (!acc) throw new HttpError(404, 'Cliente no encontrado en este complejo');
  return { channelId: acc.sales_channel_id, clienteId, items };
}

const round = (n) => Math.round(n * 100) / 100;
