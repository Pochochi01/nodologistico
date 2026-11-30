import { pool, query, withTransaction } from '../config/db.js';
import { HttpError } from '../utils/http.js';
import { listAudit } from '../services/audit.js';
import { emitEvent } from '../services/events.js';
import {
  ALERT_DAYS, RESULTADOS, cashClosings, controlHistory, createControl, filterRows, kpis, parsePeriod, posMetrics, productStock,
} from '../services/controls.js';
import { REPORTS, sendReport } from '../services/controlReports.js';

/**
 * Control operativo y rendición de puntos de venta (rol administrador).
 * Lectura: rendiciones.ver · Registrar revisiones: rendiciones.revisar (ver routes/index.js).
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
  res.json({
    periodo: period, alert_days: ALERT_DAYS, kpis: await kpis(pool, req.complexId, rows, period), rows,
    alertas: rows.flatMap((r) => r.alertas.map((a) => ({ ...a, point_of_sale_id: r.point_of_sale_id, pv: `${r.codigo} · ${r.nombre}` })))
      .sort((a, b) => ({ alta: 0, media: 1, baja: 2 }[a.severidad] - { alta: 0, media: 1, baja: 2 }[b.severidad])),
    opciones: { vendedores, puntos_venta: pvs, resultados: RESULTADOS },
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
