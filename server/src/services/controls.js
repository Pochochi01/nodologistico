import { HttpError } from '../utils/http.js';
import { round2 } from '../utils/items.js';
import { audit } from './audit.js';
import { sessionTotals } from './cashSession.js';
import { logEvent } from '../utils/logger.js';

/**
 * TEMPORARY debugging of the operational control (cash session selection / review). Enabled with DEBUG_CONTROL=1
 * in server/.env; writes to server/logs/app-YYYY-MM-DD.log (level "debug"). Remove once validated in production.
 */
export const debugControl = (msg, data) => { if (process.env.DEBUG_CONTROL === '1') logEvent('debug', `[control] ${msg}`, data); };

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

/** Latest review of each cash session (state of the session). */
export const LATEST_BY_SESSION = `(SELECT c.cash_session_id, c.id, c.resultado, c.user_id, c.fecha_revision, c.sesion_abierta FROM pos_controls c
  JOIN (SELECT cash_session_id, MAX(id) AS id FROM pos_controls WHERE cash_session_id IS NOT NULL GROUP BY cash_session_id) m ON m.id = c.id)`;
/** Reviews by PERIOD approved before version 016 (compatibility): they settle the sessions closed up to periodo_hasta. */
export const LEGACY_APPROVED = `(SELECT point_of_sale_id, MAX(periodo_hasta) AS hasta FROM pos_controls
  WHERE cash_session_id IS NULL AND resultado = 'APROBADO' GROUP BY point_of_sale_id)`;
/** A session is settled when its latest review is APPROVED (or a legacy approved period covers its closing). */
/**
 * A review is FINAL when it was registered on a CLOSED session (pos_controls.sesion_abierta = 0, migration 017).
 * A review of an OPEN session (the active cash register) is a partial count ("arqueo"): it is kept in the history but
 * it never settles the session, because sales and expenses can still be added afterwards. The flag is stored explicitly
 * (not derived from timestamps: 1-second resolution cannot order a count and a closing in the same second).
 */
export const FINAL_REVIEW = 'COALESCE(cs.cerrada_at IS NOT NULL AND ls.sesion_abierta = 0, 0)';
// COALESCE: without a review ls.* is NULL and NOT (NULL) would silently drop the session (three-valued logic)
export const SETTLED = `((COALESCE(ls.resultado, '') = 'APROBADO' AND ${FINAL_REVIEW}) OR COALESCE(cs.cerrada_at IS NOT NULL AND la.hasta IS NOT NULL AND cs.cerrada_at < la.hasta + INTERVAL 1 DAY, 0))`;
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

  const [[pvs], [sales], [orders], [moves], [stock], [closed], [openSales], [latest], [pending], [approved], [unreviewed]] = await Promise.all([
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
    // Sessions CLOSED in the period: each one is evaluated on its own (services/cashSession.js) and then added up
    db.query(
      `SELECT r.point_of_sale_id, cs.id FROM cash_sessions cs JOIN cash_registers r ON r.id = cs.register_id JOIN points_of_sale pos ON pos.id = r.point_of_sale_id
        WHERE pos.complex_id = ? AND cs.cerrada_at >= ? AND cs.cerrada_at < ? + INTERVAL 1 DAY${posSql}`, [complexId, ...range, ...posP]),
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
    // Pending settlement: sales of cash sessions whose latest review is not APPROVED (each session on its own)
    db.query(
      `SELECT s.point_of_sale_id, COUNT(*) AS ventas, SUM(s.total) AS importe,
              SUM((SELECT COALESCE(SUM(si.cantidad - si.cantidad_anulada), 0) FROM sale_items si WHERE si.sale_id = s.id)) AS unidades
         FROM sales s JOIN cash_sessions cs ON cs.id = s.session_id JOIN points_of_sale pos ON pos.id = s.point_of_sale_id
         LEFT JOIN ${LATEST_BY_SESSION} ls ON ls.cash_session_id = cs.id
         LEFT JOIN ${LEGACY_APPROVED} la ON la.point_of_sale_id = s.point_of_sale_id
        WHERE s.complex_id = ? AND s.estado <> 'ANULADA' AND NOT ${SETTLED}${posSql}
        GROUP BY s.point_of_sale_id`, [complexId, ...posP]),
    // "Settled up to": latest closing among approved sessions (or legacy approved period)
    db.query(
      `SELECT pos.id AS point_of_sale_id,
              GREATEST(COALESCE((SELECT MAX(DATE(cs.cerrada_at)) FROM cash_sessions cs JOIN cash_registers r ON r.id = cs.register_id
                                  JOIN ${LATEST_BY_SESSION} ls ON ls.cash_session_id = cs.id
                                 WHERE r.point_of_sale_id = pos.id AND ls.resultado = 'APROBADO' AND ${FINAL_REVIEW}), '1000-01-01'),
                       COALESCE((SELECT hasta FROM ${LEGACY_APPROVED} la WHERE la.point_of_sale_id = pos.id), '1000-01-01')) AS hasta
         FROM points_of_sale pos WHERE pos.complex_id = ?${posSql}`, [complexId, ...posP]),
    // Closed sessions without any review (they must be reviewed one by one)
    db.query(
      `SELECT r.point_of_sale_id, COUNT(*) AS cajas FROM cash_sessions cs JOIN cash_registers r ON r.id = cs.register_id
         JOIN points_of_sale pos ON pos.id = r.point_of_sale_id
         LEFT JOIN ${LATEST_BY_SESSION} ls ON ls.cash_session_id = cs.id
         LEFT JOIN ${LEGACY_APPROVED} la ON la.point_of_sale_id = r.point_of_sale_id
        WHERE pos.complex_id = ? AND cs.cerrada_at IS NOT NULL AND (ls.id IS NULL OR NOT ${FINAL_REVIEW}) AND NOT ${SETTLED}${posSql}
        GROUP BY r.point_of_sale_id`, [complexId, ...posP]),
  ]);
  const totals = await sessionTotals(db, closed.map((c) => c.id));
  const cash = new Map();
  for (const c of closed) {
    const t = totals.get(c.id);
    if (!t) continue;
    const a = cash.get(c.point_of_sale_id) || { cierres: 0, esperado: 0, declarado: 0, diferencia: 0, gastos: 0, cierres_con_diferencia: 0 };
    a.cierres += 1; a.esperado += t.recaudacion_esperada; a.declarado += t.recaudacion_declarada; a.diferencia += t.diferencia; a.gastos += t.gastos_total;
    if (Math.abs(t.diferencia) >= 0.01) a.cierres_con_diferencia += 1;
    cash.set(c.point_of_sale_id, a);
  }

  const S = byPos(sales); const O = byPos(orders); const M = byPos(moves); const K = byPos(stock); const C = cash; const U = byPos(unreviewed);
  const OS = byPos(openSales); const L = byPos(latest); const P = byPos(pending); const A = byPos(approved);

  return pvs.map((pv) => {
    const id = pv.point_of_sale_id;
    const s = S.get(id); const m = M.get(id); const c = C.get(id); const last = L.get(id) || null; const p = P.get(id); const os = OS.get(id);
    const stockActual = n(K.get(id)?.stock_actual);
    const esperado = round2(n(c?.esperado));
    const declarado = round2(n(c?.declarado));
    const difMonto = round2(n(c?.diferencia)); // sum of the differences of each closed session (never carried over)
    const aprobadoHasta = A.get(id)?.hasta;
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
      recaudacion_esperada: esperado, recaudacion_informada: declarado, diferencia_monto: difMonto, gastos: round2(n(c?.gastos)),
      cajas_sin_revisar: n(U.get(id)?.cajas),
      diferencia_stock: difStock,
      ventas_caja_abierta: n(os?.ventas), importe_caja_abierta: round2(n(os?.importe)),
      pendiente_ventas: n(p?.ventas), pendiente_importe: pendImporte, pendiente_unidades: n(p?.unidades),
      ultimo_aprobado: aprobadoHasta && aprobadoHasta !== '1000-01-01' ? aprobadoHasta : null,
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
  if (Math.abs(r.diferencia_monto) >= 0.01) a.push({ tipo: 'DINERO', severidad: 'alta', mensaje: `Diferencia de caja en el período (suma de cada cierre): ${r.diferencia_monto > 0 ? '+' : ''}${r.diferencia_monto.toFixed(2)} (${r.cierres_con_diferencia} cierre${r.cierres_con_diferencia === 1 ? '' : 's'})` });
  if (r.activo && r.dias_sin_revision > ALERT_DAYS) a.push({ tipo: 'SIN_REVISION', severidad: 'media', mensaje: `${r.dias_sin_revision} días sin revisión` });
  if (r.cajas_sin_revisar > 0) a.push({ tipo: 'CAJAS_SIN_REVISAR', severidad: 'media', mensaje: `${r.cajas_sin_revisar} caja${r.cajas_sin_revisar === 1 ? '' : 's'} cerrada${r.cajas_sin_revisar === 1 ? '' : 's'} sin revisar` });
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
    cajas_sin_revisar: sum('cajas_sin_revisar'),
    gastos: round2(sum('gastos')),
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

/** Cash closings of a PV in the period (PV detail). Figures from services/cashSession.js. */
export async function cashClosings(db, complexId, posId, { desde, hasta }) {
  return (await listSessions(db, complexId, { desde, hasta, posId, soloCerradas: true })).map((s) => ({
    id: s.id, caja: s.caja, abierta_at: s.abierta_at, cerrada_at: s.cerrada_at, monto_inicial: s.monto_inicial,
    efectivo_esperado: s.efectivo_esperado, efectivo_declarado: s.efectivo_declarado, gastos: s.gastos_total,
    recaudacion_esperada: s.recaudacion_esperada, recaudacion_declarada: s.recaudacion_declarada, diferencia: s.diferencia,
    cerrada_por: s.cerrada_por, estado: s.estado,
  }));
}

/** States of a cash session in the operational control. */
export const SESSION_STATES = ['ABIERTA', 'PENDIENTE', 'PENDIENTE_REVISION', 'APROBADO', 'OBSERVADO', 'RECHAZADO'];

/**
 * Cash sessions (the unit of control): one row per session, never grouped by day.
 * Filters: desde/hasta (opening date), posId, registerId, estado (SESSION_STATES), sessionId.
 * Each row carries its own figures (sessionTotals) and the state of its latest review.
 */
export async function listSessions(db, complexId, { desde, hasta, posId = null, registerId = null, estado = null, sessionId = null, soloCerradas = false }) {
  const where = ['pos.complex_id = ?']; const params = [complexId];
  if (sessionId) { where.push('cs.id = ?'); params.push(sessionId); } else {
    // The ACTIVE (open) sessions are always listed: they must be reviewable even if they were opened before "desde"
    // or the client date differs from the database date (time zones). Closed ones: opened within the period.
    where.push('((cs.abierta_at >= ? AND cs.abierta_at < ? + INTERVAL 1 DAY) OR cs.cerrada_at IS NULL)'); params.push(desde, hasta);
  }
  if (posId) { where.push('r.point_of_sale_id = ?'); params.push(posId); }
  if (registerId) { where.push('r.id = ?'); params.push(registerId); }
  if (soloCerradas) where.push('cs.cerrada_at IS NOT NULL');
  const sql = `SELECT cs.id, cs.register_id, r.codigo AS caja_codigo, r.nombre AS caja, r.point_of_sale_id, pos.codigo AS pos_codigo, pos.nombre AS punto_venta,
            cs.abierta_at, cs.cerrada_at, ua.nombre AS abierta_por, uc.nombre AS cerrada_por,
            ls.id AS control_id, ls.resultado, ls.fecha_revision, ur.nombre AS revisor, ${FINAL_REVIEW} AS revision_final,
            (la.hasta IS NOT NULL AND cs.cerrada_at IS NOT NULL AND cs.cerrada_at < la.hasta + INTERVAL 1 DAY) AS rendida_por_periodo,
            (SELECT COUNT(*) FROM pos_controls pc WHERE pc.cash_session_id = cs.id) AS revisiones
       FROM cash_sessions cs JOIN cash_registers r ON r.id = cs.register_id JOIN points_of_sale pos ON pos.id = r.point_of_sale_id
       JOIN users ua ON ua.id = cs.abierta_por LEFT JOIN users uc ON uc.id = cs.cerrada_por
       LEFT JOIN ${LATEST_BY_SESSION} ls ON ls.cash_session_id = cs.id LEFT JOIN users ur ON ur.id = ls.user_id
       LEFT JOIN ${LEGACY_APPROVED} la ON la.point_of_sale_id = r.point_of_sale_id
      WHERE ${where.join(' AND ')}
      ORDER BY (cs.cerrada_at IS NULL) DESC, cs.abierta_at DESC, cs.id DESC LIMIT 2000`;
  const [rows] = await db.query(sql, params);
  debugControl('listSessions', { sql: sql.replace(/\s+/g, ' ').slice(0, 600), params, filas: rows.length, abiertas: rows.filter((r) => !r.cerrada_at).map((r) => r.id) });
  const totals = await sessionTotals(db, rows.map((r) => r.id));
  const out = rows.map((r) => {
    const final = Boolean(n(r.revision_final));
    // Open → ABIERTA (its partial reviews are informative). Closed → result of its latest FINAL review; a partial
    // review made while it was open does not count: after closing it is PENDIENTE again (with revision_parcial).
    const st = !r.cerrada_at ? 'ABIERTA' : (r.resultado && final) ? r.resultado : (r.rendida_por_periodo ? 'APROBADO' : 'PENDIENTE');
    return { ...r, revision_final: final, revision_parcial: Boolean(r.control_id) && !final, rendida_por_periodo: Boolean(r.rendida_por_periodo),
      revisiones: n(r.revisiones), estado: st, ...totals.get(r.id) };
  });
  return estado ? out.filter((r) => r.estado === estado) : out;
}

/** History of reviews (newest first), with their counted products and the cash session they belong to. */
export async function controlHistory(db, complexId, { posId = null, sessionId = null, desde = null, hasta = null } = {}) {
  const where = ['c.complex_id = ?']; const params = [complexId];
  if (posId) { where.push('c.point_of_sale_id = ?'); params.push(posId); }
  if (sessionId) { where.push('c.cash_session_id = ?'); params.push(sessionId); }
  if (desde) { where.push('c.fecha_revision >= ?'); params.push(desde); }
  if (hasta) { where.push('c.fecha_revision < ? + INTERVAL 1 DAY'); params.push(hasta); }
  const [rows] = await db.query(
    `SELECT c.*, u.nombre AS administrador, pos.codigo AS pos_codigo, pos.nombre AS punto_venta,
            r.nombre AS caja, cs.abierta_at AS caja_abierta_at, cs.cerrada_at AS caja_cerrada_at,
            c.sesion_abierta AS parcial
       FROM pos_controls c JOIN users u ON u.id = c.user_id JOIN points_of_sale pos ON pos.id = c.point_of_sale_id
       LEFT JOIN cash_sessions cs ON cs.id = c.cash_session_id LEFT JOIN cash_registers r ON r.id = cs.register_id
      WHERE ${where.join(' AND ')} ORDER BY c.id DESC LIMIT 1000`, params);
  if (!rows.length) return rows;
  const [items] = await db.query(
    `SELECT ci.control_id, ci.product_id, p.sku, p.nombre_producto, ci.stock_teorico, ci.stock_fisico, ci.diferencia
       FROM pos_control_items ci JOIN products p ON p.id = ci.product_id WHERE ci.control_id IN (?) ORDER BY p.nombre_producto`,
    [rows.map((r) => r.id)]);
  const byCtrl = new Map();
  for (const it of items) { if (!byCtrl.has(it.control_id)) byCtrl.set(it.control_id, []); byCtrl.get(it.control_id).push(it); }
  return rows.map((r) => ({ ...r, coincide_venta_stock: Boolean(r.coincide_venta_stock), coincide_venta_dinero: Boolean(r.coincide_venta_dinero),
    coincide_sobrante: Boolean(r.coincide_sobrante), diferencias_detectadas: Boolean(r.diferencias_detectadas),
    parcial: Boolean(Number(r.parcial)), tipo: r.cash_session_id ? 'CAJA' : 'PERIODO', items: byCtrl.get(r.id) || [] }));
}

/**
 * Registers a formal review of ONE closed cash session (append-only). The figures are a SNAPSHOT of that session only
 * (services/cashSession.js): nothing from other sessions is carried over. The client sends the result, the checks,
 * optionally the money actually handed over (default: declared at closing) and an optional physical count.
 */
export async function createControl(conn, req, body) {
  const sessionId = Number(body.cash_session_id);
  if (!sessionId) throw new HttpError(400, 'Indique la caja (sesión) a revisar');
  if (!RESULTADOS.includes(body.resultado)) throw new HttpError(400, 'Resultado del control inválido');
  const obs = String(body.observaciones || '').trim().slice(0, 2000);
  if (['OBSERVADO', 'RECHAZADO'].includes(body.resultado) && !obs) throw new HttpError(400, 'Las revisiones observadas o rechazadas requieren observaciones');

  const [[sess]] = await conn.query(
    `SELECT cs.id, cs.abierta_at, cs.cerrada_at, r.point_of_sale_id, r.nombre AS caja, pos.codigo, pos.nombre
       FROM cash_sessions cs JOIN cash_registers r ON r.id = cs.register_id JOIN points_of_sale pos ON pos.id = r.point_of_sale_id
      WHERE cs.id = ? AND pos.complex_id = ? FOR UPDATE`, [sessionId, req.complexId]);
  if (!sess) throw new HttpError(404, 'Caja no encontrada en este complejo');
  const abierta = !sess.cerrada_at;
  debugControl('createControl: caja solicitada', { cash_session_id: sessionId, caja: sess.caja, abierta, cerrada_at: sess.cerrada_at, user: req.user.id });
  // Optimistic check: the client sends the state it displayed. If the session was closed (or reopened figures changed)
  // while the reviewer was looking at it, the review is rejected so it is never saved over figures nobody saw.
  if (typeof body.caja_abierta === 'boolean' && body.caja_abierta !== abierta) {
    throw new HttpError(409, abierta ? 'La caja sigue abierta: actualizá la pantalla' : 'La caja se cerró mientras la revisabas: revisá las cifras actualizadas');
  }
  const posId = sess.point_of_sale_id;
  const [prev] = await listSessions(conn, req.complexId, { sessionId });
  const t = prev; // figures of THIS session only (live for an open session, final for a closed one)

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

  const sinInformada = body.recaudacion_informada === '' || body.recaudacion_informada === undefined || body.recaudacion_informada === null;
  // Open session: there is no declared closing yet → the reviewer must enter the collection counted now (arqueo)
  if (abierta && sinInformada) throw new HttpError(400, 'Caja abierta: indique la recaudación contada en el arqueo');
  const informada = sinInformada ? t.recaudacion_declarada : round2(body.recaudacion_informada);
  if (!Number.isFinite(informada)) throw new HttpError(400, 'La recaudación informada debe ser un importe válido');
  const difMonto = round2(informada - t.recaudacion_esperada);
  const detected = Boolean(body.diferencias_detectadas) || difStockAbs > 0 || Math.abs(difMonto) >= 0.01;
  if (body.resultado === 'APROBADO' && detected && !obs) throw new HttpError(400, 'Para aprobar con diferencias detectadas, justifique en observaciones');

  const [ins] = await conn.query(
    `INSERT INTO pos_controls (complex_id, point_of_sale_id, cash_session_id, sesion_abierta, user_id, periodo_desde, periodo_hasta, resultado,
       coincide_venta_stock, coincide_venta_dinero, coincide_sobrante, diferencias_detectadas,
       ventas_cantidad, ventas_total, unidades_vendidas, total_gastos, recaudacion_esperada, recaudacion_informada, diferencia_monto,
       stock_teorico, stock_fisico, diferencia_stock, observaciones)
     VALUES (?,?,?,?,?,DATE(?),DATE(COALESCE(?, NOW())),?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, // open session (arqueo): period up to now
    [req.complexId, posId, sessionId, abierta ? 1 : 0, req.user.id, sess.abierta_at, sess.cerrada_at, body.resultado,
      body.coincide_venta_stock ? 1 : 0, body.coincide_venta_dinero ? 1 : 0, body.coincide_sobrante ? 1 : 0, detected ? 1 : 0,
      t.ventas_cantidad, t.ventas_total, t.unidades, t.gastos_total, t.recaudacion_esperada, informada, difMonto,
      stockTeorico, stockFisico, difStock, obs || null]);
  if (items.length) {
    await conn.query('INSERT INTO pos_control_items (control_id, product_id, stock_teorico, stock_fisico) VALUES ?',
      [items.map((i) => [ins.insertId, i.product_id, i.stock_teorico, i.stock_fisico])]);
  }
  await audit(conn, req, {
    entidad: 'pos_control', entidadId: ins.insertId, accion: 'REVISION',
    estadoAnterior: t.estado, estadoNuevo: body.resultado,
    valorNuevo: { cash_session_id: sessionId, point_of_sale_id: posId, caja: sess.caja, apertura: sess.abierta_at, cierre: sess.cerrada_at,
      tipo: abierta ? 'ARQUEO_PARCIAL' : 'REVISION_FINAL',
      ventas: t.ventas_cantidad, ventas_total: t.ventas_total, gastos: t.gastos_total, recaudacion_esperada: t.recaudacion_esperada,
      recaudacion_informada: informada, diferencia_monto: difMonto, diferencia_stock: difStock, productos_contados: items.length,
      diferencias_detectadas: detected, observaciones: obs || null },
  });
  const out = { id: ins.insertId, resultado: body.resultado, diferencia_monto: difMonto, diferencia_stock: difStock, diferencias_detectadas: detected,
    punto_venta: { id: posId, codigo: sess.codigo, nombre: sess.nombre }, cash_session_id: sessionId, parcial: abierta };
  debugControl('createControl: guardado', { control_id: ins.insertId, cash_session_id: sessionId, resultado: body.resultado, parcial: abierta, diferencia_monto: difMonto });
  return out;
}
