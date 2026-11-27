import { pool, query, withTransaction } from '../config/db.js';
import { HttpError, requireFields } from '../utils/http.js';
import { assertOwned } from '../utils/tenant.js';
import { addToDepot, moveBetweenLocations, recordMovements, setDepotQuantity } from '../services/stock.js';
import { audit } from '../services/audit.js';
import { invalidate } from '../services/cache.js';
import { findDedicatedSlots, toList, warnDeletedSlots } from '../services/dedicatedSlots.js';
import { logEvent } from '../utils/logger.js';
import { applySearch } from '../utils/search.js';

const intGE0 = (v) => Number.isInteger(Number(v)) && Number(v) >= 0;
const intGT0 = (v) => Number.isInteger(Number(v)) && Number(v) > 0;

/**
 * Lotes del complejo (compatibilidad v1). `ubicacion_rack` se calcula con las ubicaciones con stock del lote.
 * ?product_id= ?con_stock=1
 */
export async function listBatches(req, res) {
  const params = [req.complexId];
  let extra = '';
  if (req.query.product_id) { extra = 'AND p.id = ?'; params.push(req.query.product_id); }
  res.json(await query(
    `SELECT b.id, b.product_id, b.reception_id, b.numero_lote, b.fecha_elaboracion, b.fecha_vencimiento, b.stock_fisico, b.created_at,
            p.sku, p.nombre_producto, p.unidad_medida,
            DATEDIFF(b.fecha_vencimiento, CURDATE()) AS dias_para_vencer,
            locs.ubicacion_rack, locs.ubicaciones
       FROM inventory_batches b JOIN products p ON p.id = b.product_id
       LEFT JOIN (SELECT bl.batch_id,
                         GROUP_CONCAT(sl.codigo ORDER BY sl.pasillo, sl.modulo, sl.nivel, sl.posicion SEPARATOR ', ') AS ubicacion_rack,
                         COUNT(*) AS ubicaciones
                    FROM batch_locations bl JOIN storage_locations sl ON sl.id = bl.location_id
                   WHERE bl.cantidad > 0 AND bl.deleted_at IS NULL GROUP BY bl.batch_id) locs ON locs.batch_id = b.id
      WHERE p.complex_id = ? ${extra} ${req.query.con_stock ? 'AND b.stock_fisico > 0' : ''}
      ORDER BY p.nombre_producto, b.fecha_vencimiento IS NULL, b.fecha_vencimiento, b.created_at`,
    params,
  ));
}

/**
 * Stock por lote × ubicación (vista operativa del WMS). Filtros: ?product_id ?location_id ?q ?vencidos=1 ?con_stock=1
 * Incluye flags de vencido y de ubicación no disponible para picking.
 */
export async function listStock(req, res) {
  const where = ['sl.complex_id = ?', 'bl.deleted_at IS NULL'];
  const params = [req.complexId];
  const q = req.query;
  if (q.con_stock !== '0') where.push('bl.cantidad > 0');
  if (q.product_id) { where.push('b.product_id = ?'); params.push(Number(q.product_id)); }
  if (q.location_id) { where.push('bl.location_id = ?'); params.push(Number(q.location_id)); }
  if (q.vencidos === '1') where.push('b.fecha_vencimiento < CURDATE()');
  // Token search (any order): each word must appear in the name, SKU, batch or location
  const s = applySearch(where, params, q.q, ['p.nombre_producto', 'p.sku', 'b.numero_lote', 'sl.codigo']);
  res.json(await query(
    `SELECT bl.id, bl.batch_id, bl.location_id, bl.cantidad, bl.cantidad_reservada, bl.fecha_ingreso,
            b.product_id, b.numero_lote, b.fecha_elaboracion, b.fecha_vencimiento,
            DATEDIFF(b.fecha_vencimiento, CURDATE()) AS dias_para_vencer,
            p.sku, p.nombre_producto, p.unidad_medida,
            sl.codigo AS ubicacion, sl.pasillo, sl.modulo, sl.nivel, sl.posicion, sl.estado_operativo,
            (b.fecha_vencimiento IS NOT NULL AND b.fecha_vencimiento < CURDATE()) AS vencido
       FROM batch_locations bl
       JOIN inventory_batches b ON b.id = bl.batch_id
       JOIN products p ON p.id = b.product_id
       JOIN storage_locations sl ON sl.id = bl.location_id
      WHERE ${where.join(' AND ')}
      ORDER BY ${s.orderBy}p.nombre_producto, b.fecha_vencimiento IS NULL, b.fecha_vencimiento, sl.pasillo, sl.modulo, sl.nivel, sl.posicion
      LIMIT 2000`,
    [...params, ...s.orderParams],
  ));
}

/** Ajuste por conteo físico de un lote en una ubicación. body: { cantidad, motivo } */
export async function adjustStock(req, res) {
  const { cantidad, motivo } = req.body;
  if (!intGE0(cantidad)) throw new HttpError(400, 'Cantidad inválida');
  if (!String(motivo || '').trim()) throw new HttpError(400, 'Indique el motivo del ajuste');
  await withTransaction(async (conn) => {
    const r = await setDepotQuantity(conn, { blId: Number(req.params.id), complexId: req.complexId, nuevo: Number(cantidad) });
    await recordMovements(conn, { complexId: req.complexId, userId: req.user.id }, [
      { tipo: 'AJUSTE', product_id: r.product_id, batch_id: r.batch_id, location_id: r.location_id, cantidad: r.delta, observacion: String(motivo).slice(0, 255) },
    ]);
    await audit(conn, req, { entidad: 'inventory_batch', entidadId: r.batch_id, accion: 'AJUSTE',
      valorAnterior: { location_id: r.location_id, cantidad: r.cantidad }, valorNuevo: { location_id: r.location_id, cantidad: Number(cantidad) },
      detalle: { motivo } });
  });
  invalidate(`complex:${req.complexId}:`);
  res.json({ ok: true });
}

/** Reubicación de stock entre ubicaciones. body: { to_location_id, cantidad, motivo? } */
export async function relocateStock(req, res) {
  const { to_location_id: to, cantidad, motivo } = req.body;
  if (!intGT0(cantidad)) throw new HttpError(400, 'Cantidad inválida');
  if (!to) throw new HttpError(400, 'Indique la ubicación destino');
  await withTransaction(async (conn) => {
    const bl = await moveBetweenLocations(conn, { complexId: req.complexId, blId: Number(req.params.id), toLocationId: Number(to), cantidad: Number(cantidad) });
    const obs = `Reubicación${motivo ? `: ${motivo}` : ''}`.slice(0, 255);
    // Dos asientos internos del depósito: el total del lote no cambia, sí el saldo de cada ubicación
    await recordMovements(conn, { complexId: req.complexId, userId: req.user.id }, [
      { tipo: 'TRANSFERENCIA', product_id: bl.product_id, batch_id: bl.batch_id, location_id: bl.location_id, cantidad: -Number(cantidad), observacion: obs },
      { tipo: 'TRANSFERENCIA', product_id: bl.product_id, batch_id: bl.batch_id, location_id: Number(to), cantidad: Number(cantidad), observacion: obs },
    ]);
    await audit(conn, req, { entidad: 'inventory_batch', entidadId: bl.batch_id, accion: 'REUBICACION',
      valorAnterior: { location_id: bl.location_id }, valorNuevo: { location_id: Number(to) }, detalle: { cantidad: Number(cantidad), motivo: motivo || null } });
  });
  invalidate(`complex:${req.complexId}:`);
  res.json({ ok: true });
}

/**
 * Compatibilidad v1: PATCH /inventory/batches/:id { stock_fisico?, ubicacion_rack?, motivo? }.
 * Solo aplica si el lote está en una única ubicación; si está repartido, usar /inventory/stock/:id.
 */
export async function updateBatch(req, res) {
  const { stock_fisico, ubicacion_rack, motivo } = req.body;
  if (stock_fisico !== undefined && !intGE0(stock_fisico)) throw new HttpError(400, 'Stock inválido');
  const batchId = Number(req.params.id);
  const ctx = { complexId: req.complexId, userId: req.user.id };

  await withTransaction(async (conn) => {
    const [rows] = await conn.query(
      `SELECT bl.id, bl.cantidad, bl.location_id, b.product_id FROM batch_locations bl
         JOIN inventory_batches b ON b.id = bl.batch_id JOIN storage_locations sl ON sl.id = bl.location_id
        WHERE bl.batch_id = ? AND sl.complex_id = ? AND bl.deleted_at IS NULL FOR UPDATE`, [batchId, req.complexId]);
    const active = rows.filter((r) => r.cantidad > 0);
    const target = active.length === 1 ? active[0] : active.length === 0 && rows.length === 1 ? rows[0] : null;
    if (!target) {
      throw new HttpError(rows.length ? 409 : 404,
        rows.length ? 'El lote está en varias ubicaciones: ajuste cada una desde Stock por ubicación' : 'Lote no encontrado');
    }
    let blId = target.id;

    if (ubicacion_rack) {
      const [[loc]] = await conn.query('SELECT id FROM storage_locations WHERE complex_id = ? AND codigo = ? AND deleted_at IS NULL',
        [req.complexId, String(ubicacion_rack).toUpperCase()]);
      if (!loc) throw new HttpError(404, `Ubicación ${ubicacion_rack} inexistente`);
      if (loc.id !== target.location_id) {
        if (target.cantidad > 0) {
          await moveBetweenLocations(conn, { complexId: req.complexId, blId: target.id, toLocationId: loc.id, cantidad: target.cantidad });
          await recordMovements(conn, ctx, [
            { tipo: 'TRANSFERENCIA', product_id: target.product_id, batch_id: batchId, location_id: target.location_id, cantidad: -target.cantidad, observacion: 'Reubicación' },
            { tipo: 'TRANSFERENCIA', product_id: target.product_id, batch_id: batchId, location_id: loc.id, cantidad: target.cantidad, observacion: 'Reubicación' },
          ]);
        } else {
          await conn.query('INSERT IGNORE INTO batch_locations (batch_id, location_id, cantidad) VALUES (?,?,0)', [batchId, loc.id]);
        }
        const [[moved]] = await conn.query('SELECT id FROM batch_locations WHERE batch_id = ? AND location_id = ?', [batchId, loc.id]);
        blId = moved.id;
        await audit(conn, req, { entidad: 'inventory_batch', entidadId: batchId, accion: 'REUBICACION',
          valorAnterior: { location_id: target.location_id }, valorNuevo: { location_id: loc.id } });
      }
    }

    if (stock_fisico !== undefined) {
      const r = await setDepotQuantity(conn, { blId, complexId: req.complexId, nuevo: Number(stock_fisico) });
      const obs = String(motivo || 'Ajuste por conteo físico').slice(0, 255);
      await recordMovements(conn, ctx, [{ tipo: 'AJUSTE', product_id: r.product_id, batch_id: batchId, location_id: r.location_id, cantidad: r.delta, observacion: obs }]);
      await audit(conn, req, { entidad: 'inventory_batch', entidadId: batchId, accion: 'AJUSTE',
        valorAnterior: { cantidad: r.cantidad }, valorNuevo: { cantidad: Number(stock_fisico) }, detalle: { motivo: obs } });
    }
  });
  invalidate(`complex:${req.complexId}:`);
  res.json({ ok: true });
}

export async function listReceptions(req, res) {
  res.json(await query(
    `SELECT r.id, r.remito, r.fecha, pr.razon_social AS proveedor, u.nombre AS recibido_por,
            COALESCE(m.lotes, 0) AS lotes, COALESCE(m.unidades, 0) AS unidades_recibidas
       FROM receptions r
       JOIN providers pr ON pr.id = r.provider_id
       JOIN users u ON u.id = r.recibido_por
       LEFT JOIN (SELECT reception_id, COUNT(DISTINCT batch_id) AS lotes, SUM(cantidad) AS unidades
                    FROM stock_movements WHERE tipo = 'INGRESO' AND reception_id IS NOT NULL GROUP BY reception_id) m ON m.reception_id = r.id
      WHERE r.complex_id = ?
      ORDER BY r.fecha DESC LIMIT 100`,
    [req.complexId],
  ));
}

/**
 * Slots dedicados de los productos del complejo, para sugerir la ubicación en Recepción.
 * ?product_ids=1,2,3 (opcional; sin él devuelve todos los productos con slot). Una consulta.
 */
export async function dedicatedSlots(req, res) {
  const ids = req.query.product_ids
    ? [...new Set(String(req.query.product_ids).split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 2000)
    : null;
  const map = await findDedicatedSlots(pool, req.complexId, ids);
  warnDeletedSlots(map, { complexId: req.complexId, userId: req.user.id });
  res.json(toList(map));
}

/** Resultado de la asignación de una línea respecto del slot dedicado del producto (para log y auditoría). */
function assignmentResult(mov, item, dedicated) {
  const resultado = !dedicated ? 'SIN_SLOT'
    : dedicated.estado === 'ELIMINADO' ? 'SLOT_ELIMINADO'
      : dedicated.estado === 'INACTIVO' ? 'SLOT_INACTIVO'
        : dedicated.slot.id === mov.location_id ? 'SLOT_DEDICADO' : 'OTRA_UBICACION';
  return {
    product_id: mov.product_id, cantidad: mov.cantidad, location_id: mov.location_id,
    slot_dedicado: dedicated ? dedicated.slot.codigo : null, estado_slot: dedicated?.estado ?? null,
    origen: item._auto ? 'AUTOMATICA' : 'MANUAL', resultado,
  };
}

/**
 * Inbound: recepción de proveedor. Crea/reutiliza el lote y lo ubica.
 * Si una línea no indica ubicación y el producto tiene slot dedicado utilizable, se usa ese slot.
 * items: [{ product_id, numero_lote, fecha_elaboracion?, fecha_vencimiento?, cantidad, location_id | ubicacion_rack(código, compat v1) }]
 */
export async function createReception(req, res) {
  requireFields(req.body, ['provider_id', 'remito', 'items']);
  const { provider_id, remito, items } = req.body;
  if (!Array.isArray(items) || !items.length) throw new HttpError(400, 'Debe incluir al menos un ítem');
  for (const it of items) {
    requireFields(it, ['product_id', 'numero_lote', 'cantidad']);
    // La ubicación puede omitirse si el producto tiene slot dedicado utilizable (se valida en la transacción)
    if (!intGT0(it.cantidad)) throw new HttpError(400, 'Cantidad inválida');
    if (it.fecha_elaboracion && it.fecha_vencimiento && it.fecha_elaboracion > it.fecha_vencimiento) {
      throw new HttpError(400, `Lote ${it.numero_lote}: la elaboración no puede ser posterior al vencimiento`);
    }
  }

  let asignaciones = [];
  let slots = new Map();
  const id = await withTransaction(async (conn) => {
    await assertOwned(conn, 'providers', provider_id, req.complexId, 'Proveedor');
    const [[prov]] = await conn.query('SELECT estado, deleted_at FROM providers WHERE id = ?', [provider_id]);
    if (prov.deleted_at || prov.estado !== 'ACTIVO') throw new HttpError(422, 'El proveedor está inactivo: reactívelo para registrar recepciones');
    const ids = [...new Set(items.map((i) => Number(i.product_id)))];
    const [valid] = await conn.query('SELECT id FROM products WHERE id IN (?) AND complex_id = ? AND activo = 1', [ids, req.complexId]);
    if (valid.length !== ids.length) throw new HttpError(404, 'Producto no encontrado o inactivo en este complejo');

    // Slots dedicados de todos los productos de la recepción en UNA consulta (depósito = complejo actual)
    slots = await findDedicatedSlots(conn, req.complexId, ids);
    for (const it of items) {
      if (it.location_id || it.ubicacion_rack) continue;
      const d = slots.get(Number(it.product_id));
      if (d?.estado === 'ASIGNADO') { it.location_id = d.slot.id; it._auto = true; continue; }
      throw new HttpError(400, d?.estado === 'INACTIVO'
        ? `Cada línea debe indicar la ubicación: el slot dedicado ${d.slot.codigo} no está habilitado (${d.slot.activo ? d.slot.estado_operativo : 'INACTIVO'})`
        : 'Cada línea debe indicar la ubicación');
    }

    // Resolución de códigos de ubicación (compat v1) en una sola consulta
    const codes = [...new Set(items.filter((i) => !i.location_id).map((i) => String(i.ubicacion_rack).toUpperCase()))];
    const byCode = new Map();
    if (codes.length) {
      const [locs] = await conn.query('SELECT id, codigo FROM storage_locations WHERE complex_id = ? AND codigo IN (?) AND deleted_at IS NULL', [req.complexId, codes]);
      for (const l of locs) byCode.set(l.codigo, l.id);
      const missing = codes.filter((c) => !byCode.has(c));
      if (missing.length) throw new HttpError(404, `Ubicaciones inexistentes: ${missing.join(', ')}`);
    }

    const [r] = await conn.query('INSERT INTO receptions (complex_id, provider_id, remito, recibido_por) VALUES (?,?,?,?)',
      [req.complexId, provider_id, remito, req.user.id]);
    const movs = [];
    for (const it of items) {
      const qty = Number(it.cantidad);
      const locationId = Number(it.location_id) || byCode.get(String(it.ubicacion_rack).toUpperCase());
      // Lote nuevo (stock 0; addToDepot suma) o existente (misma partida, otra entrega). LAST_INSERT_ID devuelve el id en ambos casos.
      const [ins] = await conn.query(
        `INSERT INTO inventory_batches (product_id, reception_id, numero_lote, fecha_elaboracion, fecha_vencimiento, stock_fisico)
         VALUES (?,?,?,?,?,0)
         ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id)`,
        [it.product_id, r.insertId, String(it.numero_lote).trim().toUpperCase(), it.fecha_elaboracion || null, it.fecha_vencimiento || null],
      );
      await addToDepot(conn, { complexId: req.complexId, batchId: ins.insertId, locationId, cantidad: qty });
      movs.push({ tipo: 'INGRESO', product_id: Number(it.product_id), batch_id: ins.insertId, location_id: locationId, cantidad: qty, reception_id: r.insertId });
    }
    await recordMovements(conn, { complexId: req.complexId, userId: req.user.id }, movs);
    asignaciones = movs.map((m, k) => assignmentResult(m, items[k], slots.get(m.product_id)));
    await audit(conn, req, { entidad: 'reception', entidadId: r.insertId, accion: 'CREACION',
      valorNuevo: { remito, provider_id, lineas: movs.map((m, k) => ({ product_id: m.product_id, batch_id: m.batch_id, location_id: m.location_id, cantidad: m.cantidad, ubicacion: asignaciones[k].resultado })) } });
    return r.insertId;
  });
  invalidate(`complex:${req.complexId}:`);
  // Registro operativo de la asignación (después del commit: solo recepciones efectivas)
  logEvent('info', 'Recepción: asignación de ubicaciones', {
    deposito_complex_id: req.complexId, reception_id: id, remito, user_id: req.user.id, lineas: asignaciones,
  });
  warnDeletedSlots(slots, { complexId: req.complexId, userId: req.user.id }, { always: true });
  res.status(201).json({ id, asignaciones });
}
