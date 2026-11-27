import { pool, query, withTransaction } from '../config/db.js';
import { HttpError } from '../utils/http.js';
import { validateItems } from '../utils/items.js';
import { can } from '../middleware/permissions.js';
import { AVAILABLE_STOCK_SQL, addToPos, getPolicy, planFromDepot, recordMovements, takeFromDepot } from '../services/stock.js';
import { generateTasks } from '../services/locationReplenishment.js';
import { audit, listAudit } from '../services/audit.js';
import { emitTransferEvent } from '../services/events.js';
import { applySearch } from '../utils/search.js';
import { assignProducts } from '../services/productScope.js';
import { assertDepotCovers } from '../services/depotAvailability.js';
import { CUSTOMER_COLUMNS, CUSTOMER_JOIN_SQL, CUSTOMER_NAME_SQL, customerView, parseCustomer } from '../services/transferCustomer.js';

/**
 * TRANSFERENCIAS — entidad unificada para:
 *  - PEDIDO_PUNTO_VENTA:  BORRADOR → PENDIENTE → APROBADO → EN_PREPARACION → DESPACHADO → RECIBIDO → CERRADO
 *  - REPOSICION_DEPOSITO:            PENDIENTE → EN_PREPARACION → DESPACHADO → RECIBIDO → CERRADO
 *  After receipt, re-entries (services/returns.js) move it to PARCIALMENTE_DEVUELTO / DEVUELTO; it can be closed from any of the three.
 *  Cancelable (sin efecto en stock) mientras no se haya despachado.
 *
 * Cada acción se define una sola vez en ACTIONS: estados origen, estado destino, permiso y efecto.
 * El motor `runAction` aplica bloqueo de fila, validación de estado, permisos, efecto, auditoría y evento.
 */
const OPEN_STATES = ['PENDIENTE', 'APROBADO', 'EN_PREPARACION', 'DESPACHADO'];
const CANCELABLE = ['BORRADOR', 'PENDIENTE', 'APROBADO', 'EN_PREPARACION'];
const PREFIX = { PEDIDO_PUNTO_VENTA: 'PV', REPOSICION_DEPOSITO: 'RP' };

// ----------------------------------------------------------------- helpers

/** Restringe al PV propio si el usuario es PUNTO_VENTA. */
const ownPos = (req) => (req.user.rol === 'PUNTO_VENTA' ? req.user.point_of_sale_id : null);

async function validatePos(conn, complexId, posId) {
  const [[pos]] = await conn.query('SELECT id, activo FROM points_of_sale WHERE id = ? AND complex_id = ?', [posId, complexId]);
  if (!pos) throw new HttpError(404, 'Punto de venta no encontrado en este complejo');
  if (!pos.activo) throw new HttpError(422, 'El punto de venta está inactivo');
}

/**
 * Lee cantidades por producto del body ({items:[{product_id, <campo>}]}) y las valida contra un máximo por línea.
 * Las líneas no enviadas toman el valor por defecto (`def(item)`).
 */
function quantitiesFromBody(body, lines, field, max, def) {
  const given = new Map((body?.items || []).map((i) => [Number(i.product_id), i[field]]));
  for (const pid of given.keys()) {
    if (!lines.some((l) => l.product_id === pid)) throw new HttpError(400, `El producto ${pid} no pertenece a la transferencia`);
  }
  return lines.map((l) => {
    const v = given.has(l.product_id) ? Number(given.get(l.product_id)) : def(l);
    if (!Number.isInteger(v) || v < 0) throw new HttpError(400, `${field}: cantidad inválida para ${l.nombre_producto}`);
    if (v > max(l)) throw new HttpError(400, `${field}: ${l.nombre_producto} supera el máximo permitido (${max(l)})`);
    return { ...l, value: v };
  });
}

const LINE_FIELDS = new Set(['cantidad_aprobada', 'cantidad_despachada', 'cantidad_recibida']);
async function setLineField(conn, lines, field) {
  if (!LINE_FIELDS.has(field)) throw new Error(`Campo no permitido: ${field}`); // defensa: el nombre se interpola en SQL
  // Un UPDATE por línea con PK: N pequeño y acotado al detalle de una transferencia.
  for (const l of lines) await conn.query(`UPDATE transfer_items SET ${field} = ? WHERE id = ?`, [l.value, l.id]);
}

/** Disponible en depósito por producto (misma regla que takeFromDepot), en una sola consulta. */
async function depotAvailability(conn, productIds) {
  if (!productIds.length) return new Map();
  const [rows] = await conn.query(`SELECT * FROM (${AVAILABLE_STOCK_SQL}) dep WHERE dep.product_id IN (?)`, [productIds]);
  return new Map(rows.map((r) => [r.product_id, Number(r.disponible)]));
}

// ----------------------------------------------------------------- acciones

const ACTIONS = {
  submit: {
    perm: 'transfers.request', from: ['BORRADOR'], to: 'PENDIENTE', accion: 'ENVIO',
    async run(conn, t, lines) {
      await assertDepotCovers(conn, { complexId: t.complex_id, posId: t.point_of_sale_id, items: lines.map((l) => ({ product_id: l.product_id, cantidad: l.cantidad_solicitada })) });
      return null;
    },
  },
  approve: {
    perm: 'transfers.approve', from: ['PENDIENTE'], to: 'APROBADO', accion: 'APROBACION', tipos: ['PEDIDO_PUNTO_VENTA'],
    async run(conn, t, lines, req) {
      const q = quantitiesFromBody(req.body, lines, 'cantidad_aprobada', (l) => l.cantidad_solicitada, (l) => l.cantidad_solicitada);
      if (q.every((l) => l.value === 0)) throw new HttpError(400, 'Nada aprobado: cancele la transferencia en su lugar');
      await setLineField(conn, q, 'cantidad_aprobada');
      await conn.query('UPDATE transfers SET fecha_aprobacion = NOW(), usuario_aprobador = ? WHERE id = ?', [req.user.id, t.id]);
      return { aprobadas: Object.fromEntries(q.map((l) => [l.product_id, l.value])) };
    },
  },
  prepare: {
    perm: 'transfers.prepare', from: ['APROBADO', 'PENDIENTE'], to: 'EN_PREPARACION', accion: 'PREPARACION',
    async run(conn, t, lines, req) {
      if (t.tipo_origen === 'PEDIDO_PUNTO_VENTA' && t.estado !== 'APROBADO') throw new HttpError(409, 'El pedido debe aprobarse antes de prepararse');
      // Permite reducir lo aprobado si el depósito no llega a cubrirlo
      const q = quantitiesFromBody(req.body, lines, 'cantidad_aprobada', (l) => l.cantidad_aprobada ?? l.cantidad_solicitada, (l) => l.cantidad_aprobada ?? l.cantidad_solicitada);
      if (q.every((l) => l.value === 0)) throw new HttpError(400, 'Nada para preparar: cancele la transferencia en su lugar');
      const avail = await depotAvailability(conn, q.map((l) => l.product_id));
      const faltantes = q.filter((l) => l.value > (avail.get(l.product_id) || 0));
      if (faltantes.length) {
        throw new HttpError(409, `Stock insuficiente en depósito: ${faltantes.map((l) => `${l.nombre_producto} (disp. ${avail.get(l.product_id) || 0}, req. ${l.value})`).join('; ')}`);
      }
      await setLineField(conn, q, 'cantidad_aprobada');
      return null;
    },
  },
  dispatch: {
    perm: 'transfers.dispatch', from: ['EN_PREPARACION'], to: 'DESPACHADO', accion: 'DESPACHO',
    async run(conn, t, lines, req) {
      const q = quantitiesFromBody(req.body, lines, 'cantidad_despachada', (l) => l.cantidad_aprobada, (l) => l.cantidad_aprobada);
      if (q.every((l) => l.value === 0)) throw new HttpError(400, 'No hay unidades para despachar');
      const movs = [];
      const lotes = [];
      const policy = await getPolicy(conn, t.complex_id);
      for (const l of q) {
        if (!l.value) continue;
        const taken = await takeFromDepot(conn, { complexId: t.complex_id, policy, productId: l.product_id, cantidad: l.value, label: l.nombre_producto });
        for (const b of taken) {
          movs.push({ tipo: 'TRANSFERENCIA', product_id: l.product_id, batch_id: b.batch_id, location_id: b.location_id, cantidad: -b.cantidad, transfer_id: t.id,
            observacion: `Despacho ${t.numero} → PV ${t.pos_codigo}` });
          lotes.push({ product_id: l.product_id, batch_id: b.batch_id, location_id: b.location_id, ubicacion: b.codigo, lote: b.numero_lote, cantidad: b.cantidad });
        }
      }
      await setLineField(conn, q, 'cantidad_despachada');
      await recordMovements(conn, { complexId: t.complex_id, userId: req.user.id }, movs);
      await generateTasks(conn, { complexId: t.complex_id, userId: req.user.id, locationIds: [...new Set(lotes.map((x) => x.location_id))] });
      await conn.query('UPDATE transfers SET fecha_despacho = NOW() WHERE id = ?', [t.id]);
      return { lotes };
    },
  },
  receive: {
    perm: 'transfers.receive', from: ['DESPACHADO'], to: 'RECIBIDO', accion: 'RECEPCION',
    async run(conn, t, lines, req) {
      const q = quantitiesFromBody(req.body, lines, 'cantidad_recibida', (l) => l.cantidad_despachada ?? 0, (l) => l.cantidad_despachada ?? 0);
      const movs = [];
      for (const l of q) {
        if (!l.value) continue;
        await addToPos(conn, { posId: t.point_of_sale_id, productId: l.product_id, cantidad: l.value });
        movs.push({ tipo: 'TRANSFERENCIA', product_id: l.product_id, point_of_sale_id: t.point_of_sale_id, cantidad: l.value, transfer_id: t.id,
          observacion: `Recepción ${t.numero}` });
      }
      await setLineField(conn, q, 'cantidad_recibida');
      await recordMovements(conn, { complexId: t.complex_id, userId: req.user.id }, movs);
      const diferencias = q.filter((l) => l.value !== (l.cantidad_despachada ?? 0))
        .map((l) => ({ product_id: l.product_id, producto: l.nombre_producto, despachado: l.cantidad_despachada, recibido: l.value }));
      const obs = [t.observaciones, req.body?.observaciones,
        diferencias.length ? `Diferencias en recepción: ${diferencias.map((d) => `${d.producto} ${d.recibido}/${d.despachado}`).join(', ')}` : null]
        .filter(Boolean).join(' | ').slice(0, 1000);
      await conn.query('UPDATE transfers SET fecha_recepcion = NOW(), observaciones = ? WHERE id = ?', [obs || null, t.id]);
      return diferencias.length ? { diferencias } : null;
    },
  },
  close: {
    perm: 'transfers.close', from: ['RECIBIDO', 'PARCIALMENTE_DEVUELTO', 'DEVUELTO'], to: 'CERRADO', accion: 'CIERRE',
  },
  cancel: {
    perm: 'transfers.cancel', from: CANCELABLE, to: 'CANCELADO', accion: 'CANCELACION',
    async run(conn, t, _lines, req) {
      const motivo = String(req.body?.motivo || '').trim();
      if (!motivo) throw new HttpError(400, 'Indique el motivo de cancelación');
      if (req.user.rol === 'PUNTO_VENTA' && !['BORRADOR', 'PENDIENTE'].includes(t.estado)) {
        throw new HttpError(403, 'El punto de venta solo puede cancelar pedidos aún no aprobados');
      }
      const obs = [t.observaciones, `Cancelado: ${motivo}`].filter(Boolean).join(' | ').slice(0, 1000);
      await conn.query('UPDATE transfers SET observaciones = ? WHERE id = ?', [obs, t.id]);
      return { motivo };
    },
  },
};

/** Motor de transiciones: bloqueo, validaciones, efecto, auditoría y notificación en tiempo real. */
export const runAction = (name) => async (req, res) => {
  const action = ACTIONS[name];
  if (!can(req.user, action.perm)) throw new HttpError(403, 'No tiene permisos para esta acción');
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, 'Transferencia no encontrada');
  const result = await withTransaction(async (conn) => {
    const [[t]] = await conn.query(
      `SELECT t.*, pos.codigo AS pos_codigo FROM transfers t JOIN points_of_sale pos ON pos.id = t.point_of_sale_id
        WHERE t.id = ? AND t.complex_id = ? FOR UPDATE`, [id, req.complexId]);
    if (!t || (ownPos(req) && t.point_of_sale_id !== ownPos(req))) throw new HttpError(404, 'Transferencia no encontrada');
    if (action.tipos && !action.tipos.includes(t.tipo_origen)) throw new HttpError(409, `Acción no aplicable a ${t.tipo_origen}`);
    if (!action.from.includes(t.estado)) throw new HttpError(409, `No se puede ${action.accion.toLowerCase()} una transferencia en estado ${t.estado}`);
    const [lines] = await conn.query(
      `SELECT ti.*, p.nombre_producto FROM transfer_items ti JOIN products p ON p.id = ti.product_id WHERE ti.transfer_id = ? FOR UPDATE`, [id]);
    const detalle = action.run ? await action.run(conn, t, lines, req) : null;
    await conn.query('UPDATE transfers SET estado = ? WHERE id = ?', [action.to, id]);
    await audit(conn, req, { entidad: 'transfer', entidadId: id, accion: action.accion, estadoAnterior: t.estado, estadoNuevo: action.to, detalle });
    return { t, detalle };
  });
  emitTransferEvent(req.complexId, { type: 'status', id, estado: action.to, point_of_sale_id: result.t.point_of_sale_id });
  res.json({ ok: true, estado: action.to, detalle: result.detalle });
};

// ----------------------------------------------------------------- CRUD

/**
 * Alta.
 *  - PUNTO_VENTA: siempre PEDIDO_PUNTO_VENTA a su propio PV. `enviar=false` lo deja en BORRADOR.
 *  - Depósito (transfers.replenish): REPOSICION_DEPOSITO, nace PENDIENTE y aprobada (lo decide el propio depósito).
 *  - ADMIN puede además cargar un PEDIDO_PUNTO_VENTA en nombre de un PV.
 *  - `cliente` (opcional, solo PEDIDO_PUNTO_VENTA): registrado ({tipo:'REGISTRADO', customer_id}) o manual
 *    ({tipo:'MANUAL', nombre, telefono?, documento?, observaciones?}). Ver services/transferCustomer.js.
 */
export async function create(req, res) {
  const isPv = req.user.rol === 'PUNTO_VENTA';
  const tipo = isPv ? 'PEDIDO_PUNTO_VENTA' : req.body.tipo_origen || 'REPOSICION_DEPOSITO';
  if (!PREFIX[tipo]) throw new HttpError(400, 'tipo_origen inválido');
  if (!can(req.user, tipo === 'PEDIDO_PUNTO_VENTA' ? 'transfers.request' : 'transfers.replenish')) {
    throw new HttpError(403, 'No tiene permisos para crear este tipo de transferencia');
  }
  const posId = isPv ? req.user.point_of_sale_id : Number(req.body.point_of_sale_id);
  if (!posId) throw new HttpError(400, 'Seleccione el punto de venta destino');
  const estado = tipo === 'REPOSICION_DEPOSITO' ? 'PENDIENTE' : req.body.enviar === false ? 'BORRADOR' : 'PENDIENTE';
  const observaciones = req.body.observaciones ? String(req.body.observaciones).slice(0, 1000) : null;

  const created = await withTransaction(async (conn) => {
    await validatePos(conn, req.complexId, posId);
    const items = await validateItems(conn, req.complexId, req.body.items);
    const isRepo = tipo === 'REPOSICION_DEPOSITO';
    if (isRepo && req.body.cliente) throw new HttpError(400, 'Las reposiciones del depósito no llevan cliente');
    const cli = (await parseCustomer(conn, req.complexId, req.body.cliente)) || await parseCustomer(conn, req.complexId, null);
    // The order is built from the depot catalog: ordering (or sending) a product assigns it to the PV,
    // so later it can receive, see and sell it. validateItems already ensured they are active products of the complex.
    await assignProducts(conn, { posId, productIds: items.map((i) => i.product_id) });
    // Final validation of the confirmation: nothing above what the depot can transfer (drafts are validated when sent)
    if (estado !== 'BORRADOR') await assertDepotCovers(conn, { complexId: req.complexId, posId, items });
    const [r] = await conn.query(
      `INSERT INTO transfers (complex_id, numero, tipo_origen, point_of_sale_id, estado, usuario_creador, usuario_aprobador, fecha_aprobacion, observaciones,
                              ${CUSTOMER_COLUMNS.join(', ')})
       VALUES (?, UUID_SHORT(), ?, ?, ?, ?, ?, ?, ?, ${CUSTOMER_COLUMNS.map(() => '?').join(', ')})`,
      [req.complexId, tipo, posId, estado, req.user.id, isRepo ? req.user.id : null, isRepo ? new Date() : null, observaciones,
        ...CUSTOMER_COLUMNS.map((c) => cli[c])],
    );
    const numero = `${PREFIX[tipo]}-${String(r.insertId).padStart(6, '0')}`;
    await conn.query('UPDATE transfers SET numero = ? WHERE id = ?', [numero, r.insertId]);
    await conn.query('INSERT INTO transfer_items (transfer_id, product_id, cantidad_solicitada, cantidad_aprobada) VALUES ?',
      [items.map((i) => [r.insertId, i.product_id, i.cantidad, isRepo ? i.cantidad : null])]);
    await audit(conn, req, { entidad: 'transfer', entidadId: r.insertId, accion: 'CREACION', estadoNuevo: estado,
      detalle: { tipo_origen: tipo, point_of_sale_id: posId, items, ...(cli.customer_id || cli.cliente_manual_nombre ? { cliente: cli } : {}) } });
    return { id: r.insertId, numero, estado };
  });
  emitTransferEvent(req.complexId, { type: 'created', id: created.id, estado: created.estado, point_of_sale_id: posId });
  res.status(201).json(created);
}

/** Edición de ítems en BORRADOR (solo el PV dueño o admin). */
export async function updateDraft(req, res) {
  await withTransaction(async (conn) => {
    const [[t]] = await conn.query('SELECT id, estado, point_of_sale_id FROM transfers WHERE id = ? AND complex_id = ? FOR UPDATE', [req.params.id, req.complexId]);
    if (!t || (ownPos(req) && t.point_of_sale_id !== ownPos(req))) throw new HttpError(404, 'Transferencia no encontrada');
    if (t.estado !== 'BORRADOR') throw new HttpError(409, 'Solo se pueden editar borradores');
    if (!can(req.user, 'transfers.request')) throw new HttpError(403, 'No tiene permisos');
    const items = await validateItems(conn, req.complexId, req.body.items);
    await assignProducts(conn, { posId: t.point_of_sale_id, productIds: items.map((i) => i.product_id) });
    await conn.query('DELETE FROM transfer_items WHERE transfer_id = ?', [t.id]);
    await conn.query('INSERT INTO transfer_items (transfer_id, product_id, cantidad_solicitada) VALUES ?', [items.map((i) => [t.id, i.product_id, i.cantidad])]);
    if (req.body.observaciones !== undefined) await conn.query('UPDATE transfers SET observaciones = ? WHERE id = ?', [String(req.body.observaciones || '').slice(0, 1000) || null, t.id]);
    const cli = await parseCustomer(conn, req.complexId, req.body.cliente); // undefined = the customer is not touched
    if (cli) await conn.query(`UPDATE transfers SET ${CUSTOMER_COLUMNS.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, [...CUSTOMER_COLUMNS.map((c) => cli[c]), t.id]);
    await audit(conn, req, { entidad: 'transfer', entidadId: t.id, accion: 'EDICION', estadoAnterior: 'BORRADOR', estadoNuevo: 'BORRADOR', detalle: { items, ...(cli ? { cliente: cli } : {}) } });
  });
  res.json({ ok: true });
}

/**
 * PATCH /transfers/:id/customer { cliente } — changes the customer of a PV order while it is editable
 * (BORRADOR or PENDIENTE: it does not affect quantities or stock). Allows registered ⇄ manual ⇄ none. Audited.
 */
export async function setCustomer(req, res) {
  const out = await withTransaction(async (conn) => {
    const [[t]] = await conn.query(
      `SELECT id, estado, tipo_origen, point_of_sale_id, ${CUSTOMER_COLUMNS.join(', ')} FROM transfers WHERE id = ? AND complex_id = ? FOR UPDATE`,
      [req.params.id, req.complexId]);
    if (!t || (ownPos(req) && t.point_of_sale_id !== ownPos(req))) throw new HttpError(404, 'Pedido no encontrado');
    if (t.tipo_origen !== 'PEDIDO_PUNTO_VENTA') throw new HttpError(409, 'Solo los pedidos de punto de venta llevan cliente');
    if (!['BORRADOR', 'PENDIENTE'].includes(t.estado)) throw new HttpError(409, `El cliente solo se puede cambiar en pedidos en borrador o pendientes (estado actual: ${t.estado})`);
    if (req.body?.cliente === undefined) throw new HttpError(400, 'Indique el cliente (o null para quitarlo)');
    const cli = await parseCustomer(conn, req.complexId, req.body.cliente);
    await conn.query(`UPDATE transfers SET ${CUSTOMER_COLUMNS.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, [...CUSTOMER_COLUMNS.map((c) => cli[c]), t.id]);
    const before = Object.fromEntries(CUSTOMER_COLUMNS.map((c) => [c, t[c]]));
    await audit(conn, req, { entidad: 'transfer', entidadId: t.id, accion: 'CAMBIO_CLIENTE', valorAnterior: before, valorNuevo: cli });
    return { point_of_sale_id: t.point_of_sale_id, estado: t.estado };
  });
  emitTransferEvent(req.complexId, { type: 'status', id: Number(req.params.id), estado: out.estado, point_of_sale_id: out.point_of_sale_id });
  res.json({ ok: true });
}

/** Listado con filtros: ?estado=A,B &tipo= &point_of_sale_id= &q= (número). Agregados en la misma consulta (sin N+1). */
export async function list(req, res) {
  const where = ['t.complex_id = ?'];
  const params = [req.complexId];
  const pos = ownPos(req) || (req.query.point_of_sale_id ? Number(req.query.point_of_sale_id) : null);
  if (pos) { where.push('t.point_of_sale_id = ?'); params.push(pos); }
  if (req.query.estado) { where.push('t.estado IN (?)'); params.push(String(req.query.estado).split(',')); }
  if (req.query.tipo) { where.push('t.tipo_origen = ?'); params.push(req.query.tipo); }
  const s = applySearch(where, params, req.query.q, ['t.numero', 'pos.nombre', 'pos.codigo', 'cu.nombre', 't.cliente_manual_nombre']);
  res.json(await query(
    `SELECT t.id, t.numero, t.tipo_origen, t.estado, t.fecha_solicitud, t.fecha_aprobacion, t.fecha_despacho, t.fecha_recepcion, t.updated_at,
            t.point_of_sale_id, pos.nombre AS punto_venta, pos.codigo AS pos_codigo, uc.nombre AS creador,
            t.customer_id, ${CUSTOMER_NAME_SQL} AS cliente,
            CASE WHEN t.customer_id IS NOT NULL THEN 'REGISTRADO' WHEN t.cliente_manual_nombre IS NOT NULL THEN 'MANUAL' END AS cliente_tipo,
            agg.items, agg.unidades_solicitadas, agg.unidades_despachadas, agg.unidades_recibidas
       FROM transfers t
       JOIN points_of_sale pos ON pos.id = t.point_of_sale_id
       ${CUSTOMER_JOIN_SQL}
       JOIN users uc ON uc.id = t.usuario_creador
       JOIN (SELECT transfer_id, COUNT(*) AS items, SUM(cantidad_solicitada) AS unidades_solicitadas,
                    SUM(cantidad_despachada) AS unidades_despachadas, SUM(cantidad_recibida) AS unidades_recibidas
               FROM transfer_items GROUP BY transfer_id) agg ON agg.transfer_id = t.id
      WHERE ${where.join(' AND ')}
      ORDER BY ${s.orderBy}t.updated_at DESC, t.id DESC LIMIT 300`,
    [...params, ...s.orderParams],
  ));
}

/** Detalle: cabecera + ítems (con disponible en depósito y stock del PV) + movimientos con lotes + auditoría. 4 consultas fijas. */
export async function detail(req, res) {
  const [t] = await query(
    `SELECT t.*, pos.nombre AS punto_venta, pos.codigo AS pos_codigo, pos.direccion AS pos_direccion,
            uc.nombre AS creador, ua.nombre AS aprobador,
            cu.nombre AS cu_nombre, cu.dni AS cu_dni, cu.telefono AS cu_telefono, cu.email AS cu_email, cu.direccion AS cu_direccion
       FROM transfers t
       JOIN points_of_sale pos ON pos.id = t.point_of_sale_id
       ${CUSTOMER_JOIN_SQL}
       JOIN users uc ON uc.id = t.usuario_creador
       LEFT JOIN users ua ON ua.id = t.usuario_aprobador
      WHERE t.id = ? AND t.complex_id = ?`, [req.params.id, req.complexId]);
  if (!t || (ownPos(req) && t.point_of_sale_id !== ownPos(req))) throw new HttpError(404, 'Transferencia no encontrada');
  const [items, movimientos, auditoria, reingresos] = await Promise.all([
    query(
      `SELECT ti.*, p.sku, p.nombre_producto, p.unidad_medida,
              COALESCE(dep.disponible, 0) AS disponible_deposito, COALESCE(ps.stock_actual, 0) AS stock_pv
         FROM transfer_items ti
         JOIN products p ON p.id = ti.product_id
         LEFT JOIN (${AVAILABLE_STOCK_SQL}) dep ON dep.product_id = ti.product_id
         LEFT JOIN pos_stock ps ON ps.point_of_sale_id = ? AND ps.product_id = ti.product_id
        WHERE ti.transfer_id = ? ORDER BY p.nombre_producto`, [t.point_of_sale_id, t.id]),
    query(
      `SELECT m.id, m.tipo, m.product_id, m.cantidad, m.point_of_sale_id, m.created_at, m.observacion,
              b.numero_lote, b.fecha_vencimiento, sl.codigo AS ubicacion_rack, u.nombre AS usuario
         FROM stock_movements m
         LEFT JOIN inventory_batches b ON b.id = m.batch_id
         LEFT JOIN storage_locations sl ON sl.id = m.location_id
         LEFT JOIN users u ON u.id = m.user_id
        WHERE m.transfer_id = ? ORDER BY m.id`, [t.id]),
    listAudit(pool, { entidad: 'transfer', entidadId: t.id }),
    query(
      `SELECT r.id, r.numero, r.created_at, r.unidades, rr.nombre AS motivo, u.nombre AS usuario
         FROM product_returns r JOIN return_reasons rr ON rr.id = r.reason_id JOIN users u ON u.id = r.user_id
        WHERE r.transfer_id = ? ORDER BY r.id`, [t.id]),
  ]);
  const { cu_nombre: _n, cu_dni: _d, cu_telefono: _t, cu_email: _e, cu_direccion: _a, ...head } = t;
  res.json({ ...head, cliente: customerView(t), items, movimientos, auditoria, reingresos });
}

/**
 * Orden de preparación: plan de retiro sugerido (FIFO/FEFO, multilote) para las cantidades aprobadas.
 * Vista previa sin bloqueo; el retiro real se recalcula al despachar.
 */
export async function pickingPlan(req, res) {
  const [[t]] = await pool.query('SELECT id, numero, estado, point_of_sale_id, complex_id FROM transfers WHERE id = ? AND complex_id = ?', [req.params.id, req.complexId]);
  if (!t || (ownPos(req) && t.point_of_sale_id !== ownPos(req))) throw new HttpError(404, 'Transferencia no encontrada');
  const [lines] = await pool.query(
    `SELECT ti.product_id, COALESCE(ti.cantidad_aprobada, ti.cantidad_solicitada) AS cantidad, p.sku, p.nombre_producto, p.unidad_medida
       FROM transfer_items ti JOIN products p ON p.id = ti.product_id WHERE ti.transfer_id = ? ORDER BY p.nombre_producto`, [t.id]);
  const policy = await getPolicy(pool, t.complex_id);
  const out = [];
  for (const l of lines) {
    if (!l.cantidad) continue;
    const { plan, faltante } = await planFromDepot(pool, { complexId: t.complex_id, productId: l.product_id, cantidad: l.cantidad, policy });
    out.push({ ...l, faltante, retiros: plan.map(({ bl_id, ...p }) => p) });
  }
  res.json({ numero: t.numero, estado: t.estado, politica: policy.metodo, lineas: out });
}

export { OPEN_STATES };
