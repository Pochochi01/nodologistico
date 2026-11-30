import { HttpError } from '../utils/http.js';
import { round2 } from '../utils/items.js';
import { audit } from './audit.js';

/**
 * Control operativo y rendición de puntos de venta.
 *
 * Fuente de verdad = tablas existentes (no se duplica información):
 *   ventas            sales / sale_items (anuladas totales excluidas; unidades netas de anulaciones parciales)
 *   dinero            cash_sessions cerradas: efectivo_esperado (sistema) vs efectivo_declarado (rendido al cierre)
 *   stock             pos_stock (actual) + stock_movements (inicial / teórico al cierre del período)
 *   pedidos           transfers (sin borradores ni cancelados)
 *   revisiones        pos_controls / pos_control_items (append-only) — el estado del PV es la última revisión
 *
 * Definiciones (documentadas también en docs/CONTROL_OPERATIVO.md):
 *   stock asignado      unidades recibidas del depósito en el período (movimientos + con transferencia)
 *   stock inicial       stock actual − movimientos desde el inicio del período
 *   stock teórico       stock actual − movimientos posteriores al fin del período
 *   diferencia de stock físico − teórico del último conteo registrado en una revisión
 *   diferencia monetaria efectivo declarado − esperado de los cierres de caja del período
 *   pendiente de rendir ventas posteriores a la última revisión APROBADA (acumulado, no depende del filtro de fechas)
 */

export const RESULTADOS = ['APROBADO', 'OBSERVADO', 'RECHAZADO', 'PENDIENTE_REVISION'];
/** Días sin revisión a partir de los cuales se alerta. */
export const ALERT_DAYS = 7;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const localIso = (d) => d.toLocaleDateString('sv-SE'); // YYYY-MM-DD en hora local del servidor

/** Período validado (por defecto, los últimos 30 días). */
export function parsePeriod(q = {}) {
  const today = new Date();
  const hasta = DATE_RE.test(q.hasta || '') ? q.hasta : localIso(today);
  const desde = DATE_RE.test(q.desde || '') ? q.desde : localIso(new Date(today.getTime() - 29 * 86400000));
  if (desde > hasta) throw new HttpError(400, 'La fecha "desde" debe ser anterior o igual a "hasta"');
  return { desde, hasta };
}

const byPos = (rows) => new Map(rows.map((r) => [r.point_of_sale_id, r]));
const n = (v) => Number(v) || 0;

/**
 * Métricas por punto de venta para el período. `posId` limita a un PV; `vendedorId` filtra las métricas de ventas.
 * Devuelve filas ya clasificadas (estado de revisión, rendición, semáforo y alertas).
 */
export async function posMetrics(db, complexId, { desde, hasta, posId = null, vendedorId = null }) {
  const posSql = posId ? ' AND pos.id = ?' : '';
  const posP = posId ? [posId] : [];
  const sellerSql = vendedorId ? ' AND s.user_id = ?' : '';
  const sellerP = vendedorId ? [vendedorId] : [];
  const range = [desde, hasta];

  const [[pvs], [sales], [orders], [moves], [stock], [cash], [openSales], [latest], [pending], [approved]] = await Promise.all([
    db.query(
      `SELECT pos.id AS point_of_sale_id, pos.codigo, pos.nombre, pos.activo, pos.created_at,
              GROUP_CONCAT(DISTINCT CASE WHEN u.activo = 1 THEN u.nombre END ORDER BY u.nombre SEPARATOR ', ') AS responsables
         FROM points_of_sale pos LEFT JOIN users u ON u.point_of_sale_id = pos.id AND u.rol = 'PUNTO_VENTA'
        WHERE pos.complex_id = ?${posSql} GROUP BY pos.id ORDER BY pos.codigo`, [complexId, ...posP]),
    db.query(
      `SELECT s.point_of_sale_id, COUNT(*) AS ventas, SUM(s.total) AS importe,
              SUM((SELECT COALESCE(SUM(si.cantidad - si.cantidad_anulada), 0) FROM sale_items si WHERE si.sale_id = s.id)) AS unidades
         FROM sales s JOIN points_of_sale pos ON pos.id = s.point_of_sale_id
        WHERE s.complex_id = ? AND s.estado <> 'ANULADA' AND s.created_at >= ? AND s.created_at < ? + INTERVAL 1 DAY${posSql}${sellerSql}
        GROUP BY s.point_of_sale_id`, [complexId, ...range, ...posP, ...sellerP]),
    db.query(
      `SELECT t.point_of_sale_id, COUNT(*) AS pedidos FROM transfers t JOIN points_of_sale pos ON pos.id = t.point_of_sale_id
        WHERE t.complex_id = ? AND t.estado NOT IN ('BORRADOR','CANCELADO') AND t.fecha_solicitud >= ? AND t.fecha_solicitud < ? + INTERVAL 1 DAY${posSql}
        GROUP BY t.point_of_sale_id`, [complexId, ...range, ...posP]),
    db.query(
      `SELECT m.point_of_sale_id,
              SUM(CASE WHEN m.cantidad > 0 AND m.transfer_id IS NOT NULL AND m.created_at >= ? AND m.created_at < ? + INTERVAL 1 DAY THEN m.cantidad ELSE 0 END) AS asignado,
              SUM(CASE WHEN m.cantidad > 0 AND m.created_at >= ? AND m.created_at < ? + INTERVAL 1 DAY THEN m.cantidad ELSE 0 END) AS entradas,
              SUM(CASE WHEN m.cantidad < 0 AND m.created_at >= ? AND m.created_at < ? + INTERVAL 1 DAY THEN -m.cantidad ELSE 0 END) AS salidas,
              SUM(CASE WHEN m.created_at >= ? THEN m.cantidad ELSE 0 END) AS mov_desde,
              SUM(CASE WHEN m.created_at >= ? + INTERVAL 1 DAY THEN m.cantidad ELSE 0 END) AS mov_post
         FROM stock_movements m JOIN points_of_sale pos ON pos.id = m.point_of_sale_id
        WHERE m.complex_id = ? AND m.created_at >= ?${posSql}
        GROUP BY m.point_of_sale_id`, [...range, ...range, ...range, desde, hasta, complexId, desde, ...posP]),
    db.query(
      `SELECT ps.point_of_sale_id, SUM(ps.stock_actual) AS stock_actual FROM pos_stock ps JOIN points_of_sale pos ON pos.id = ps.point_of_sale_id
        WHERE pos.complex_id = ?${posSql} GROUP BY ps.point_of_sale_id`, [complexId, ...posP]),
    db.query(
      `SELECT r.point_of_sale_id, COUNT(*) AS cierres, SUM(cs.efectivo_esperado) AS esperado, SUM(cs.efectivo_declarado) AS declarado,
              SUM(ABS(cs.efectivo_declarado - cs.efectivo_esperado) >= 0.01) AS cierres_con_diferencia
         FROM cash_sessions cs JOIN cash_registers r ON r.id = cs.register_id JOIN points_of_sale pos ON pos.id = r.point_of_sale_id
        WHERE pos.complex_id = ? AND cs.cerrada_at >= ? AND cs.cerrada_at < ? + INTERVAL 1 DAY${posSql}
        GROUP BY r.point_of_sale_id`, [complexId, ...range, ...posP]),
    // Sales whose cash register is still open: not settled yet (independent of the date filter)
    db.query(
      `SELECT s.point_of_sale_id, COUNT(*) AS ventas, SUM(s.total) AS importe
         FROM sales s JOIN cash_sessions cs ON cs.id = s.session_id JOIN points_of_sale pos ON pos.id = s.point_of_sale_id
        WHERE s.complex_id = ? AND cs.cerrada_at IS NULL AND s.estado <> 'ANULADA'${posSql}
        GROUP BY s.point_of_sale_id`, [complexId, ...posP]),
    db.query(
      `SELECT c.point_of_sale_id, c.id, c.resultado, c.fecha_revision, c.periodo_desde, c.periodo_hasta, c.diferencia_stock, c.diferencia_monto,
              c.stock_fisico, u.nombre AS administrador, DATEDIFF(NOW(), c.fecha_revision) AS dias
         FROM pos_controls c
         JOIN (SELECT point_of_sale_id, MAX(id) AS id FROM pos_controls WHERE complex_id = ? GROUP BY point_of_sale_id) l ON l.id = c.id
         JOIN users u ON u.id = c.user_id JOIN points_of_sale pos ON pos.id = c.point_of_sale_id
        WHERE 1 = 1${posSql}`, [complexId, ...posP]),
    // Pending settlement: sales after the period of the last APPROVED review (accumulated)
    db.query(
      `SELECT s.point_of_sale_id, COUNT(*) AS ventas, SUM(s.total) AS importe,
              SUM((SELECT COALESCE(SUM(si.cantidad - si.cantidad_anulada), 0) FROM sale_items si WHERE si.sale_id = s.id)) AS unidades
         FROM sales s JOIN points_of_sale pos ON pos.id = s.point_of_sale_id
         LEFT JOIN (SELECT point_of_sale_id, MAX(periodo_hasta) AS hasta FROM pos_controls
                     WHERE complex_id = ? AND resultado = 'APROBADO' GROUP BY point_of_sale_id) a ON a.point_of_sale_id = s.point_of_sale_id
        WHERE s.complex_id = ? AND s.estado <> 'ANULADA' AND (a.hasta IS NULL OR s.created_at >= a.hasta + INTERVAL 1 DAY)${posSql}
        GROUP BY s.point_of_sale_id`, [complexId, complexId, ...posP]),
    db.query(
      `SELECT c.point_of_sale_id, MAX(c.periodo_hasta) AS hasta FROM pos_controls c JOIN points_of_sale pos ON pos.id = c.point_of_sale_id
        WHERE c.complex_id = ? AND c.resultado = 'APROBADO'${posSql} GROUP BY c.point_of_sale_id`, [complexId, ...posP]),
  ]);

  const S = byPos(sales); const O = byPos(orders); const M = byPos(moves); const K = byPos(stock); const C = byPos(cash);
  const OS = byPos(openSales); const L = byPos(latest); const P = byPos(pending); const A = byPos(approved);

  return pvs.map((pv) => {
    const id = pv.point_of_sale_id;
    const s = S.get(id); const m = M.get(id); const c = C.get(id); const last = L.get(id) || null; const p = P.get(id); const os = OS.get(id);
    const stockActual = n(K.get(id)?.stock_actual);
    const esperado = round2(n(c?.esperado));
    const declarado = round2(n(c?.declarado));
    const difMonto = round2(declarado - esperado);
    const difStock = n(last?.diferencia_stock);
    const diasSinRevision = last ? n(last.dias) : Math.max(0, Math.floor((Date.now() - new Date(pv.created_at.replace(' ', 'T')).getTime()) / 86400000));
    const pendImporte = round2(n(p?.importe));
    const row = {
      point_of_sale_id: id, codigo: pv.codigo, nombre: pv.nombre, activo: Boolean(pv.activo), fecha_apertura: pv.created_at,
      responsables: pv.responsables || null,
      ventas: n(s?.ventas), importe: round2(n(s?.importe)), unidades: n(s?.unidades), pedidos: n(O.get(id)?.pedidos),
      stock_asignado: n(m?.asignado), entradas: n(m?.entradas), salidas: n(m?.salidas),
      stock_inicial: stockActual - n(m?.mov_desde), stock_teorico: stockActual - n(m?.mov_post), stock_actual: stockActual,
      cierres: n(c?.cierres), cierres_con_diferencia: n(c?.cierres_con_diferencia),
      recaudacion_esperada: esperado, recaudacion_informada: declarado, diferencia_monto: difMonto,
      diferencia_stock: difStock,
      ventas_caja_abierta: n(os?.ventas), importe_caja_abierta: round2(n(os?.importe)),
      pendiente_ventas: n(p?.ventas), pendiente_importe: pendImporte, pendiente_unidades: n(p?.unidades),
      ultimo_aprobado: A.get(id)?.hasta || null,
      estado_rendicion: pendImporte > 0 ? 'PENDIENTE' : 'AL_DIA',
      estado_revision: last ? last.resultado : 'SIN_CONTROL',
      ultima_revision: last ? { id: last.id, fecha: last.fecha_revision, administrador: last.administrador, resultado: last.resultado,
        periodo_desde: last.periodo_desde, periodo_hasta: last.periodo_hasta, diferencia_monto: n(last.diferencia_monto) } : null,
      dias_sin_revision: diasSinRevision,
    };
    row.alertas = alertsFor(row);
    // Traffic light: red = differences; yellow = pending review / settlement; green = no differences and up to date
    row.semaforo = (difStock !== 0 || Math.abs(difMonto) >= 0.01 || ['OBSERVADO', 'RECHAZADO'].includes(row.estado_revision)) ? 'rojo'
      : (row.estado_revision !== 'APROBADO' || row.estado_rendicion === 'PENDIENTE' || diasSinRevision > ALERT_DAYS) ? 'amarillo' : 'verde';
    return row;
  });
}

/** Automatic alerts of a PV row. */
function alertsFor(r) {
  const a = [];
  if (r.diferencia_stock !== 0) a.push({ tipo: 'STOCK', severidad: 'alta', mensaje: `Diferencia de stock en el último conteo: ${r.diferencia_stock > 0 ? '+' : ''}${r.diferencia_stock} u.` });
  if (Math.abs(r.diferencia_monto) >= 0.01) a.push({ tipo: 'DINERO', severidad: 'alta', mensaje: `Diferencia de caja en el período: ${r.diferencia_monto > 0 ? '+' : ''}${r.diferencia_monto.toFixed(2)} (${r.cierres_con_diferencia} cierre${r.cierres_con_diferencia === 1 ? '' : 's'})` });
  if (r.activo && r.dias_sin_revision > ALERT_DAYS) a.push({ tipo: 'SIN_REVISION', severidad: 'media', mensaje: `${r.dias_sin_revision} días sin revisión` });
  if (r.pendiente_ventas > 0) a.push({ tipo: 'SIN_RENDICION', severidad: 'media', mensaje: `${r.pendiente_ventas} venta${r.pendiente_ventas === 1 ? '' : 's'} sin rendición aprobada` });
  if (r.ventas_caja_abierta > 0) a.push({ tipo: 'CAJA_ABIERTA', severidad: 'baja', mensaje: `${r.ventas_caja_abierta} venta${r.ventas_caja_abierta === 1 ? '' : 's'} en caja aún abierta` });
  return a;
}

/** Applies the state filters of the dashboard (after aggregation). */
export function filterRows(rows, q = {}) {
  return rows.filter((r) => (!q.estado_revision || r.estado_revision === q.estado_revision)
    && (!q.estado_rendicion || r.estado_rendicion === q.estado_rendicion));
}

/** Global KPIs over the (filtered) rows + reviews registered in the period. */
export async function kpis(db, complexId, rows, { desde, hasta }) {
  const sum = (k) => rows.reduce((a, r) => a + r[k], 0);
  const ids = rows.map((r) => r.point_of_sale_id);
  const porResultado = Object.fromEntries(RESULTADOS.map((k) => [k, 0]));
  if (ids.length) {
    const [res] = await db.query(
      `SELECT resultado, COUNT(*) AS n FROM pos_controls
        WHERE complex_id = ? AND point_of_sale_id IN (?) AND fecha_revision >= ? AND fecha_revision < ? + INTERVAL 1 DAY GROUP BY resultado`,
      [complexId, ids, desde, hasta]);
    for (const r of res) porResultado[r.resultado] = n(r.n);
  }
  return {
    ventas: sum('ventas'), importe: round2(sum('importe')), pedidos: sum('pedidos'), unidades: sum('unidades'),
    stock_asignado: sum('stock_asignado'), stock_actual: sum('stock_actual'),
    mercaderia_pendiente: sum('pendiente_unidades'), importe_pendiente: round2(sum('pendiente_importe')),
    rendiciones_pendientes: rows.filter((r) => r.estado_rendicion === 'PENDIENTE').length,
    revisiones: porResultado,
    diferencias_stock: rows.reduce((a, r) => a + Math.abs(r.diferencia_stock), 0),
    pv_con_diferencia_stock: rows.filter((r) => r.diferencia_stock !== 0).length,
    diferencias_monto: round2(sum('diferencia_monto')),
    pv_con_diferencia_monto: rows.filter((r) => Math.abs(r.diferencia_monto) >= 0.01).length,
  };
}

/** Per-product stock of a PV for the physical count: current (system) and theoretical at the end of the period. */
export async function productStock(db, complexId, posId, { hasta }) {
  const [rows] = await db.query(
    `SELECT p.id AS product_id, p.sku, p.nombre_producto, p.unidad_medida, ps.stock_actual,
            ps.stock_actual - COALESCE((SELECT SUM(m.cantidad) FROM stock_movements m
                                         WHERE m.point_of_sale_id = ps.point_of_sale_id AND m.product_id = ps.product_id
                                           AND m.created_at >= ? + INTERVAL 1 DAY), 0) AS stock_teorico
       FROM pos_stock ps JOIN products p ON p.id = ps.product_id JOIN points_of_sale pos ON pos.id = ps.point_of_sale_id
      WHERE ps.point_of_sale_id = ? AND pos.complex_id = ?
      ORDER BY p.nombre_producto`, [hasta, posId, complexId]);
  return rows;
}

export async function cashClosings(db, complexId, posId, { desde, hasta }) {
  const [rows] = await db.query(
    `SELECT cs.id, r.nombre AS caja, cs.abierta_at, cs.cerrada_at, cs.monto_inicial, cs.efectivo_esperado, cs.efectivo_declarado,
            ROUND(cs.efectivo_declarado - cs.efectivo_esperado, 2) AS diferencia, u.nombre AS cerrada_por
       FROM cash_sessions cs JOIN cash_registers r ON r.id = cs.register_id JOIN points_of_sale pos ON pos.id = r.point_of_sale_id
       LEFT JOIN users u ON u.id = cs.cerrada_por
      WHERE pos.complex_id = ? AND r.point_of_sale_id = ? AND cs.cerrada_at >= ? AND cs.cerrada_at < ? + INTERVAL 1 DAY
      ORDER BY cs.cerrada_at DESC`, [complexId, posId, desde, hasta]);
  return rows;
}

/** History of reviews (chronological, newest first), with their counted products. */
export async function controlHistory(db, complexId, { posId = null, desde = null, hasta = null } = {}) {
  const where = ['c.complex_id = ?']; const params = [complexId];
  if (posId) { where.push('c.point_of_sale_id = ?'); params.push(posId); }
  if (desde) { where.push('c.fecha_revision >= ?'); params.push(desde); }
  if (hasta) { where.push('c.fecha_revision < ? + INTERVAL 1 DAY'); params.push(hasta); }
  const [rows] = await db.query(
    `SELECT c.*, u.nombre AS administrador, pos.codigo AS pos_codigo, pos.nombre AS punto_venta
       FROM pos_controls c JOIN users u ON u.id = c.user_id JOIN points_of_sale pos ON pos.id = c.point_of_sale_id
      WHERE ${where.join(' AND ')} ORDER BY c.id DESC LIMIT 1000`, params);
  if (!rows.length) return rows;
  const [items] = await db.query(
    `SELECT ci.control_id, ci.product_id, p.sku, p.nombre_producto, ci.stock_teorico, ci.stock_fisico, ci.diferencia
       FROM pos_control_items ci JOIN products p ON p.id = ci.product_id WHERE ci.control_id IN (?) ORDER BY p.nombre_producto`,
    [rows.map((r) => r.id)]);
  const byCtrl = new Map();
  for (const it of items) { if (!byCtrl.has(it.control_id)) byCtrl.set(it.control_id, []); byCtrl.get(it.control_id).push(it); }
  return rows.map((r) => ({ ...r, coincide_venta_stock: Boolean(r.coincide_venta_stock), coincide_venta_dinero: Boolean(r.coincide_venta_dinero),
    coincide_sobrante: Boolean(r.coincide_sobrante), diferencias_detectadas: Boolean(r.diferencias_detectadas), items: byCtrl.get(r.id) || [] }));
}

/**
 * Registers a formal review (append-only). The figures are a SNAPSHOT computed by the server for the period;
 * the client only sends the result, the checks, the money handed over and the optional physical count.
 */
export async function createControl(conn, req, body) {
  const posId = Number(body.point_of_sale_id);
  if (!posId) throw new HttpError(400, 'Indique el punto de venta');
  const { desde, hasta } = parsePeriod({ desde: body.periodo_desde, hasta: body.periodo_hasta });
  if (!RESULTADOS.includes(body.resultado)) throw new HttpError(400, 'Resultado del control inválido');
  const obs = String(body.observaciones || '').trim().slice(0, 2000);
  if (['OBSERVADO', 'RECHAZADO'].includes(body.resultado) && !obs) throw new HttpError(400, 'Las revisiones observadas o rechazadas requieren observaciones');

  const [[pv]] = await conn.query('SELECT id, codigo, nombre FROM points_of_sale WHERE id = ? AND complex_id = ?', [posId, req.complexId]);
  if (!pv) throw new HttpError(404, 'Punto de venta no encontrado en este complejo');
  const [row] = await posMetrics(conn, req.complexId, { desde, hasta, posId });

  // Physical count (optional): compared against the CURRENT system stock (the count is made now)
  const conteo = Array.isArray(body.conteo) ? body.conteo.filter((c) => c && c.stock_fisico !== '' && c.stock_fisico !== null && c.stock_fisico !== undefined) : [];
  let items = [];
  if (conteo.length) {
    const ids = conteo.map((c) => Number(c.product_id));
    if (new Set(ids).size !== ids.length) throw new HttpError(400, 'Hay productos repetidos en el conteo');
    for (const c of conteo) {
      const f = Number(c.stock_fisico);
      if (!Number.isInteger(f) || f < 0) throw new HttpError(400, 'El stock físico debe ser un entero mayor o igual a 0');
    }
    const [st] = await conn.query('SELECT product_id, stock_actual FROM pos_stock WHERE point_of_sale_id = ? AND product_id IN (?) FOR UPDATE', [posId, ids]);
    const cur = new Map(st.map((s) => [s.product_id, s.stock_actual]));
    items = conteo.map((c) => {
      const pid = Number(c.product_id);
      if (!cur.has(pid)) throw new HttpError(400, `El producto ${pid} no está asignado a este punto de venta`);
      return { product_id: pid, stock_teorico: cur.get(pid), stock_fisico: Number(c.stock_fisico) };
    });
  }
  const stockTeorico = items.reduce((a, i) => a + i.stock_teorico, 0);
  const stockFisico = items.length ? items.reduce((a, i) => a + i.stock_fisico, 0) : null;
  const difStock = items.reduce((a, i) => a + (i.stock_fisico - i.stock_teorico), 0);
  const difStockAbs = items.reduce((a, i) => a + Math.abs(i.stock_fisico - i.stock_teorico), 0);

  const informada = body.recaudacion_informada === '' || body.recaudacion_informada === undefined || body.recaudacion_informada === null
    ? row.recaudacion_informada : round2(body.recaudacion_informada);
  if (!(informada >= 0)) throw new HttpError(400, 'La recaudación informada debe ser un importe mayor o igual a 0');
  const difMonto = round2(informada - row.recaudacion_esperada);
  const detected = Boolean(body.diferencias_detectadas) || difStockAbs > 0 || Math.abs(difMonto) >= 0.01;
  if (body.resultado === 'APROBADO' && detected && !obs) throw new HttpError(400, 'Para aprobar con diferencias detectadas, justifique en observaciones');

  const [ins] = await conn.query(
    `INSERT INTO pos_controls (complex_id, point_of_sale_id, user_id, periodo_desde, periodo_hasta, resultado,
       coincide_venta_stock, coincide_venta_dinero, coincide_sobrante, diferencias_detectadas,
       ventas_cantidad, ventas_total, unidades_vendidas, recaudacion_esperada, recaudacion_informada, diferencia_monto,
       stock_teorico, stock_fisico, diferencia_stock, observaciones)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [req.complexId, posId, req.user.id, desde, hasta, body.resultado,
      body.coincide_venta_stock ? 1 : 0, body.coincide_venta_dinero ? 1 : 0, body.coincide_sobrante ? 1 : 0, detected ? 1 : 0,
      row.ventas, row.importe, row.unidades, row.recaudacion_esperada, informada, difMonto,
      stockTeorico, stockFisico, difStock, obs || null]);
  if (items.length) {
    await conn.query('INSERT INTO pos_control_items (control_id, product_id, stock_teorico, stock_fisico) VALUES ?',
      [items.map((i) => [ins.insertId, i.product_id, i.stock_teorico, i.stock_fisico])]);
  }
  await audit(conn, req, {
    entidad: 'pos_control', entidadId: ins.insertId, accion: 'REVISION',
    estadoAnterior: row.estado_revision, estadoNuevo: body.resultado,
    valorNuevo: { point_of_sale_id: posId, periodo: [desde, hasta], ventas: row.ventas, ventas_total: row.importe,
      recaudacion_esperada: row.recaudacion_esperada, recaudacion_informada: informada, diferencia_monto: difMonto,
      diferencia_stock: difStock, productos_contados: items.length, diferencias_detectadas: detected, observaciones: obs || null },
  });
  return { id: ins.insertId, resultado: body.resultado, diferencia_monto: difMonto, diferencia_stock: difStock, diferencias_detectadas: detected, punto_venta: pv };
}
