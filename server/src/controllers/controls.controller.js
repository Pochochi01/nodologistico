import { pool, query, withTransaction } from '../config/db.js';
import { HttpError } from '../utils/http.js';
import { listAudit } from '../services/audit.js';
import { emitEvent } from '../services/events.js';
import {
  ALERT_DAYS, RESULTADOS, SESSION_STATES, cashClosings, controlHistory, createControl, filterRows, kpis, listSessions, parsePeriod, posMetrics, productStock,
} from '../services/controls.js';
import { listBySession } from '../services/cashExpenses.js';
import { REPORTS, sendReport } from '../services/controlReports.js';

/**
 * Control operativo y rendición de puntos de venta.
 * Access: EVERY administrator (scope SUPER_ADMIN / ADMIN_COMPLEJO) views and reviews (routes/index.js);
 * each review keeps the user who made it. The unit of control is the CASH SESSION.
 */
const optId = (v) => (v ? Number(v) || null : null);

/** Dashboard: KPIs, grid per PV, alerts and the filter options. */
export async function overview(req, res) {
  const period = parsePeriod(req.query);
  const posId = optId(req.query.point_of_sale_id);
  const vendedorId = optId(req.query.vendedor_id);
  const all = await posMetrics(pool, req.complexId, { ...period, posId, vendedorId });
  const rows = filterRows(all, req.query);
  const [vendedores, pvs] = await Promise.all([
    query(`SELECT u.id, u.nombre, pos.codigo AS pos_codigo FROM users u JOIN points_of_sale pos ON pos.id = u.point_of_sale_id
            WHERE u.complex_id = ? AND u.rol = 'PUNTO_VENTA' ORDER BY u.nombre`, [req.complexId]),
    query('SELECT id, codigo, nombre, activo FROM points_of_sale WHERE complex_id = ? ORDER BY codigo', [req.complexId]),
  ]);
  const cajas = await query(
    `SELECT r.id, r.codigo, r.nombre, r.point_of_sale_id, pos.codigo AS pos_codigo FROM cash_registers r
       JOIN points_of_sale pos ON pos.id = r.point_of_sale_id WHERE pos.complex_id = ? ORDER BY pos.codigo, r.codigo`, [req.complexId]);
  res.json({
    periodo: period, alert_days: ALERT_DAYS, kpis: await kpis(pool, req.complexId, rows, period), rows,
    alertas: rows.flatMap((r) => r.alertas.map((a) => ({ ...a, point_of_sale_id: r.point_of_sale_id, pv: `${r.codigo} · ${r.nombre}` })))
      .sort((a, b) => ({ alta: 0, media: 1, baja: 2 }[a.severidad] - { alta: 0, media: 1, baja: 2 }[b.severidad])),
    opciones: { vendedores, puntos_venta: pvs, cajas, resultados: RESULTADOS, estados_caja: SESSION_STATES },
  });
}

/** PV detail: general data, operational summary, per-product stock (for the count), cash closings and review history. */
export async function detail(req, res) {
  const period = parsePeriod(req.query);
  const posId = Number(req.params.id);
  const [row] = await posMetrics(pool, req.complexId, { ...period, posId });
  if (!row) throw new HttpError(404, 'Punto de venta no encontrado en este complejo');
  const [stock, cierres, historial, vendedores] = await Promise.all([
    productStock(pool, req.complexId, posId, period),
    cashClosings(pool, req.complexId, posId, period),
    controlHistory(pool, req.complexId, { posId }),
    query(`SELECT DISTINCT u.id, u.nombre FROM users u
            WHERE u.complex_id = ? AND (u.point_of_sale_id = ? OR u.id IN (SELECT user_id FROM sales WHERE point_of_sale_id = ?)) ORDER BY u.nombre`,
    [req.complexId, posId, posId]),
  ]);
  res.json({ periodo: period, resumen: row, stock, cierres, historial, vendedores });
}

/**
 * Cash sessions of the period, ONE ROW PER SESSION (several per day are listed separately, never grouped):
 * GET /controls/sessions?desde&hasta&point_of_sale_id&register_id&estado
 */
export async function sessions(req, res) {
  const period = parsePeriod(req.query);
  const estado = SESSION_STATES.includes(req.query.estado) ? req.query.estado : null;
  const rows = await listSessions(pool, req.complexId, {
    ...period, posId: optId(req.query.point_of_sale_id), registerId: optId(req.query.register_id), estado,
  });
  const sum = (k) => Math.round(rows.reduce((a, r) => a + (Number(r[k]) || 0), 0) * 100) / 100;
  res.json({
    periodo: period, rows,
    totales: { cajas: rows.length, ventas: sum('ventas_total'), gastos: sum('gastos_total'), esperada: sum('recaudacion_esperada'),
      declarada: sum('recaudacion_declarada'), diferencia: sum('diferencia'), pendientes: rows.filter((r) => r.estado === 'PENDIENTE').length },
  });
}

/** One cash session: its own figures, payments by method, expenses (with receipts), sales count and its review history. */
export async function sessionDetail(req, res) {
  const id = Number(req.params.id);
  const [row] = await listSessions(pool, req.complexId, { sessionId: id });
  if (!row) throw new HttpError(404, 'Caja no encontrada en este complejo');
  const [porMetodo, gastos, historial, stock] = await Promise.all([
    query('SELECT metodo, concepto, COUNT(*) AS operaciones, SUM(monto) AS monto FROM payments WHERE session_id = ? GROUP BY metodo, concepto ORDER BY metodo, concepto', [id]),
    listBySession(pool, req.complexId, id),
    controlHistory(pool, req.complexId, { sessionId: id }),
    productStock(pool, req.complexId, row.point_of_sale_id, { hasta: parsePeriod({}).hasta }),
  ]);
  res.json({ sesion: row, porMetodo, gastos, historial, stock });
}

/** Audit trail of one review (audit_log, immutable). */
export async function audit(req, res) {
  const [c] = await query('SELECT id FROM pos_controls WHERE id = ? AND complex_id = ?', [req.params.id, req.complexId]);
  if (!c) throw new HttpError(404, 'Revisión no encontrada');
  res.json(await listAudit(pool, { entidad: 'pos_control', entidadId: c.id }));
}

/** Registers a formal review (append-only; never edited nor deleted). */
export async function create(req, res) {
  const out = await withTransaction((conn) => createControl(conn, req, req.body || {}));
  emitEvent(req.complexId, { entity: 'control', type: 'created', id: out.id, point_of_sale_id: out.punto_venta.id });
  res.status(201).json(out);
}

/** Exportable reports: /controls/reports/:tipo?format=pdf|xlsx|csv&desde&hasta&point_of_sale_id */
export async function report(req, res) {
  if (!REPORTS[req.params.tipo]) throw new HttpError(404, 'Reporte inexistente');
  const period = parsePeriod(req.query);
  const posId = optId(req.query.point_of_sale_id);
  const [[cx]] = await pool.query('SELECT nombre FROM complexes WHERE id = ?', [req.complexId]);
  let posName = null;
  if (posId) {
    const [[pv]] = await pool.query('SELECT codigo, nombre FROM points_of_sale WHERE id = ? AND complex_id = ?', [posId, req.complexId]);
    if (!pv) throw new HttpError(404, 'Punto de venta no encontrado en este complejo');
    posName = `${pv.codigo} · ${pv.nombre}`;
  }
  const [[u]] = await pool.query('SELECT nombre FROM users WHERE id = ?', [req.user.id]);
  await sendReport(res, pool, {
    tipo: req.params.tipo, format: String(req.query.format || 'pdf'), complexId: req.complexId, complexName: cx?.nombre || '',
    user: u?.nombre || '', filters: { ...period, posId, posName },
  });
}
