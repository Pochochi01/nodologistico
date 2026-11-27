import { query } from '../config/db.js';
import { OPEN_STATES } from './transfers.controller.js';
import { AVAILABLE_STOCK_BY_COMPLEX_SQL } from '../services/stock.js';
import { SUGGESTED_SQL } from '../services/depotAvailability.js';

/**
 * Sugerencias de reposición (NO genera movimientos ni transferencias: el depósito las convierte
 * en REPOSICION_DEPOSITO vía POST /transfers).
 *
 * Regla: si stock_actual + en_camino < stock_minimo → sugerido = stock_optimo − stock_actual − en_camino.
 * `en_camino` = unidades de transferencias abiertas (PENDIENTE…DESPACHADO) hacia ese PV, para no sugerir dos veces.
 * Ej.: actual 6, mínimo 20, óptimo 50, nada en camino → 44.
 */
export async function suggestions(req, res) {
  const params = [OPEN_STATES, req.complexId, req.complexId, req.complexId];
  let extra = '';
  if (req.query.point_of_sale_id) { extra = 'AND pos.id = ?'; params.push(Number(req.query.point_of_sale_id)); }
  const rows = await query(
    `SELECT pos.id AS point_of_sale_id, pos.codigo AS pos_codigo, pos.nombre AS punto_venta,
            p.id AS product_id, p.sku, p.nombre_producto, p.unidad_medida,
            ps.stock_actual, ps.stock_minimo, ps.stock_optimo,
            COALESCE(op.en_camino, 0) AS en_camino,
            COALESCE(dep.disponible, 0) AS disponible_deposito,
            ${SUGGESTED_SQL('ps', 'COALESCE(op.en_camino, 0)')} AS sugerido
       FROM pos_stock ps
       JOIN points_of_sale pos ON pos.id = ps.point_of_sale_id
       JOIN products p ON p.id = ps.product_id
       LEFT JOIN (SELECT t.point_of_sale_id, ti.product_id,
                         SUM(COALESCE(ti.cantidad_despachada, ti.cantidad_aprobada, ti.cantidad_solicitada)) AS en_camino
                    FROM transfers t JOIN transfer_items ti ON ti.transfer_id = t.id
                   WHERE t.estado IN (?) AND t.complex_id = ?
                   GROUP BY t.point_of_sale_id, ti.product_id) op
              ON op.point_of_sale_id = ps.point_of_sale_id AND op.product_id = ps.product_id
       LEFT JOIN (${AVAILABLE_STOCK_BY_COMPLEX_SQL}) dep ON dep.product_id = ps.product_id
      WHERE pos.complex_id = ? AND pos.activo = 1 AND p.activo = 1 AND ps.asignado = 1
        AND ps.stock_minimo IS NOT NULL AND ps.stock_optimo IS NOT NULL
        AND ps.stock_actual + COALESCE(op.en_camino, 0) < ps.stock_minimo
        ${extra}
      ORDER BY pos.codigo, (ps.stock_actual / NULLIF(ps.stock_minimo, 0)), p.nombre_producto`,
    params,
  );
  res.json(rows.map((r) => ({ ...r, cubierto_por_deposito: Math.min(r.sugerido, r.disponible_deposito) })));
}
