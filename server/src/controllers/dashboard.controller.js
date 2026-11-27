import { query } from '../config/db.js';
import { HttpError } from '../utils/http.js';
import { cached, complexKey } from '../services/cache.js';
import { AVAILABLE_STOCK_BY_COMPLEX_SQL } from '../services/stock.js';

/** Panel del depósito: stock, pedidos de clientes, transferencias, faltantes y bajo stock en PV. */
export async function complexKpis(req, res) {
  res.json(await cached(complexKey(req.complexId, 'dashboard'), 10_000, () => computeComplexKpis(req.complexId)));
}

async function computeComplexKpis(id) {
  const [[stock], estados, porCanal, vencimientos, [transferencias], faltantes, bajoStock, [ubicaciones], [vencidos]] = await Promise.all([
    query(
      `SELECT COUNT(DISTINCT p.id) AS productos, COALESCE(SUM(b.stock_fisico),0) AS unidades,
              COALESCE(SUM(b.stock_fisico * p.costo_base),0) AS valor_costo
         FROM products p LEFT JOIN inventory_batches b ON b.product_id = p.id WHERE p.complex_id = ?`, [id]),
    query('SELECT estado, COUNT(*) AS cantidad, COALESCE(SUM(total),0) AS monto FROM orders WHERE complex_id = ? GROUP BY estado', [id]),
    query(
      `SELECT sc.codigo, sc.nombre, COUNT(o.id) AS pedidos, COALESCE(SUM(o.total),0) AS monto
         FROM sales_channels sc LEFT JOIN orders o ON o.sales_channel_id = sc.id AND o.created_at >= CURDATE() - INTERVAL 30 DAY
        WHERE sc.complex_id = ? GROUP BY sc.id ORDER BY sc.id`, [id]),
    query(
      `SELECT b.id, b.numero_lote, b.fecha_vencimiento, b.stock_fisico, p.nombre_producto,
              (SELECT GROUP_CONCAT(sl.codigo ORDER BY sl.codigo SEPARATOR ', ') FROM batch_locations bl
                 JOIN storage_locations sl ON sl.id = bl.location_id WHERE bl.batch_id = b.id AND bl.cantidad > 0 AND bl.deleted_at IS NULL) AS ubicacion_rack,
              DATEDIFF(b.fecha_vencimiento, CURDATE()) AS dias
         FROM inventory_batches b JOIN products p ON p.id = b.product_id
        WHERE p.complex_id = ? AND b.stock_fisico > 0 AND b.fecha_vencimiento IS NOT NULL
          AND b.fecha_vencimiento <= CURDATE() + INTERVAL 30 DAY
        ORDER BY b.fecha_vencimiento LIMIT 10`, [id]),
    query(
      `SELECT SUM(tipo_origen = 'PEDIDO_PUNTO_VENTA' AND estado = 'PENDIENTE') AS pedidos_pendientes,
              SUM(tipo_origen = 'PEDIDO_PUNTO_VENTA' AND estado = 'APROBADO') AS pedidos_aprobados,
              SUM(tipo_origen = 'REPOSICION_DEPOSITO' AND estado = 'PENDIENTE') AS reposiciones_pendientes,
              SUM(estado = 'EN_PREPARACION') AS en_preparacion,
              SUM(estado = 'DESPACHADO') AS en_transito,
              SUM(estado IN ('RECIBIDO','PARCIALMENTE_DEVUELTO','DEVUELTO')) AS por_cerrar
         FROM transfers WHERE complex_id = ?`, [id]),
    // Faltantes: demanda comprometida (transferencias aún no despachadas) mayor al disponible del depósito
    query(
      `SELECT p.id, p.sku, p.nombre_producto, COALESCE(dep.disponible,0) AS disponible, d.demanda,
              d.demanda - COALESCE(dep.disponible,0) AS faltante
         FROM (SELECT ti.product_id, SUM(COALESCE(ti.cantidad_aprobada, ti.cantidad_solicitada)) AS demanda
                 FROM transfers t JOIN transfer_items ti ON ti.transfer_id = t.id
                WHERE t.complex_id = ? AND t.estado IN ('PENDIENTE','APROBADO','EN_PREPARACION')
                GROUP BY ti.product_id) d
         JOIN products p ON p.id = d.product_id
         LEFT JOIN (${AVAILABLE_STOCK_BY_COMPLEX_SQL}) dep ON dep.product_id = d.product_id
        WHERE d.demanda > COALESCE(dep.disponible,0)
        ORDER BY faltante DESC LIMIT 10`, [id, id]),
    query(
      `SELECT pos.codigo AS pos_codigo, pos.nombre AS punto_venta, p.nombre_producto, ps.stock_actual, ps.stock_minimo, ps.stock_optimo
         FROM pos_stock ps JOIN points_of_sale pos ON pos.id = ps.point_of_sale_id JOIN products p ON p.id = ps.product_id
        WHERE pos.complex_id = ? AND pos.activo = 1 AND ps.stock_minimo IS NOT NULL AND ps.stock_actual < ps.stock_minimo
        ORDER BY ps.stock_actual / NULLIF(ps.stock_minimo,0), pos.codigo LIMIT 10`, [id]),
    query(
      `SELECT COUNT(*) AS total,
              SUM(sl.estado_operativo = 'HABILITADA' AND COALESCE(oc.ocupado,0) > 0) AS ocupadas,
              SUM(sl.estado_operativo = 'HABILITADA' AND COALESCE(oc.ocupado,0) = 0) AS libres,
              SUM(sl.estado_operativo <> 'HABILITADA') AS no_operativas
         FROM storage_locations sl
         LEFT JOIN (SELECT location_id, SUM(cantidad) AS ocupado FROM batch_locations WHERE deleted_at IS NULL GROUP BY location_id) oc ON oc.location_id = sl.id
        WHERE sl.complex_id = ? AND sl.deleted_at IS NULL AND sl.activo = 1`, [id]),
    query(
      `SELECT COUNT(DISTINCT b.id) AS lotes, COALESCE(SUM(bl.cantidad),0) AS unidades
         FROM batch_locations bl JOIN inventory_batches b ON b.id = bl.batch_id JOIN storage_locations sl ON sl.id = bl.location_id
        WHERE sl.complex_id = ? AND bl.deleted_at IS NULL AND bl.cantidad > 0 AND b.fecha_vencimiento < CURDATE()`, [id]),
  ]);
  const num = (v) => Number(v || 0);
  return ({
    stock, estados, porCanal, vencimientos, faltantes, bajoStock,
    ubicaciones: Object.fromEntries(Object.entries(ubicaciones || {}).map(([k, v]) => [k, Number(v || 0)])),
    vencidos: { lotes: Number(vencidos?.lotes || 0), unidades: Number(vencidos?.unidades || 0) },
    transferencias: Object.fromEntries(Object.entries(transferencias || {}).map(([k, v]) => [k, num(v)])),
  });
}

/** Panel del punto de venta: stock bajo, pedidos abiertos, recepciones pendientes y últimos movimientos. */
export async function posKpis(req, res) {
  const posId = req.user.rol === 'PUNTO_VENTA' ? req.user.point_of_sale_id : Number(req.query.point_of_sale_id);
  if (!posId) throw new HttpError(400, 'point_of_sale_id requerido');
  const [pos] = (await query('SELECT id, codigo, nombre, direccion FROM points_of_sale WHERE id = ? AND complex_id = ?', [posId, req.complexId]));
  if (!pos) throw new HttpError(404, 'Punto de venta no encontrado');
  const [bajoStock, [contadores], recepciones, movimientos, [ventasHoy]] = await Promise.all([
    query(
      `SELECT p.id AS product_id, p.nombre_producto, p.sku, ps.stock_actual, ps.stock_minimo, ps.stock_optimo
         FROM pos_stock ps JOIN products p ON p.id = ps.product_id
        WHERE ps.point_of_sale_id = ? AND ps.asignado = 1 AND ps.stock_minimo IS NOT NULL AND ps.stock_actual < ps.stock_minimo AND p.activo = 1
        ORDER BY ps.stock_actual / NULLIF(ps.stock_minimo,0)`, [posId]),
    query(
      `SELECT SUM(estado IN ('BORRADOR','PENDIENTE','APROBADO','EN_PREPARACION')) AS pedidos_abiertos,
              SUM(estado = 'DESPACHADO') AS recepciones_pendientes,
              SUM(estado = 'BORRADOR') AS borradores
         FROM transfers WHERE point_of_sale_id = ?`, [posId]),
    query(
      `SELECT id, numero, tipo_origen, fecha_despacho FROM transfers
        WHERE point_of_sale_id = ? AND estado = 'DESPACHADO' ORDER BY fecha_despacho`, [posId]),
    query(
      `SELECT m.id, m.tipo, m.cantidad, m.created_at, p.nombre_producto, t.numero AS transferencia
         FROM stock_movements m JOIN products p ON p.id = m.product_id LEFT JOIN transfers t ON t.id = m.transfer_id
         JOIN pos_stock pa ON pa.point_of_sale_id = m.point_of_sale_id AND pa.product_id = m.product_id AND pa.asignado = 1
        WHERE m.point_of_sale_id = ? ORDER BY m.id DESC LIMIT 10`, [posId]),
    query(
      `SELECT COUNT(*) AS cantidad, COALESCE(SUM(total), 0) AS total FROM sales
        WHERE point_of_sale_id = ? AND estado <> 'ANULADA' AND created_at >= CURDATE()`, [posId]),
  ]);
  res.json({
    pos, bajoStock, recepciones, movimientos,
    ventas_hoy: { cantidad: Number(ventasHoy?.cantidad || 0), total: Number(ventasHoy?.total || 0) },
    pedidos_abiertos: Number(contadores?.pedidos_abiertos || 0),
    recepciones_pendientes: Number(contadores?.recepciones_pendientes || 0),
    borradores: Number(contadores?.borradores || 0),
  });
}

/**
 * Dashboard logístico (Módulo 9). Una consulta por bloque, todas en paralelo, acotadas por índices de complejo.
 * Series pensadas para gráficos: ocupación por pasillo, stock por ubicación física, vencimientos por semana, flujo diario.
 */
export async function logisticsKpis(req, res) {
  res.json(await cached(complexKey(req.complexId, 'logistics'), 10_000, () => computeLogistics(req.complexId)));
}

async function computeLogistics(id) {
  const [[stock], [venc], [ubic], [tareas], [picking], porPasillo, porUbicacion, vencSemanas, flujo] = await Promise.all([
    query(
      `SELECT COALESCE(SUM(bl.cantidad),0) AS total, COALESCE(SUM(bl.cantidad_reservada),0) AS reservado
         FROM batch_locations bl JOIN storage_locations sl ON sl.id = bl.location_id
        WHERE sl.complex_id = ? AND bl.deleted_at IS NULL`, [id]),
    query(
      `SELECT COALESCE(SUM(b.fecha_vencimiento < CURDATE()), 0) AS lotes_vencidos,
              COALESCE(SUM(IF(b.fecha_vencimiento < CURDATE(), bl.cantidad, 0)), 0) AS unidades_vencidas,
              COALESCE(SUM(b.fecha_vencimiento BETWEEN CURDATE() AND CURDATE() + INTERVAL 30 DAY), 0) AS lotes_por_vencer,
              COALESCE(SUM(IF(b.fecha_vencimiento BETWEEN CURDATE() AND CURDATE() + INTERVAL 30 DAY, bl.cantidad, 0)), 0) AS unidades_por_vencer
         FROM batch_locations bl JOIN inventory_batches b ON b.id = bl.batch_id JOIN storage_locations sl ON sl.id = bl.location_id
        WHERE sl.complex_id = ? AND bl.deleted_at IS NULL AND bl.cantidad > 0`, [id]),
    query(
      `SELECT COUNT(*) AS total,
              COALESCE(SUM(sl.estado_operativo = 'HABILITADA' AND COALESCE(oc.o,0) > 0), 0) AS ocupadas,
              COALESCE(SUM(sl.estado_operativo = 'HABILITADA' AND COALESCE(oc.o,0) = 0), 0) AS libres,
              COALESCE(SUM(sl.estado_operativo <> 'HABILITADA'), 0) AS no_operativas
         FROM storage_locations sl
         LEFT JOIN (SELECT location_id, SUM(cantidad) AS o FROM batch_locations WHERE deleted_at IS NULL GROUP BY location_id) oc ON oc.location_id = sl.id
        WHERE sl.complex_id = ? AND sl.deleted_at IS NULL AND sl.activo = 1`, [id]),
    query(
      `SELECT (SELECT COUNT(*) FROM location_replenishment_tasks WHERE complex_id = ? AND estado = 'PENDIENTE') AS ubicaciones,
              (SELECT COUNT(*) FROM transfers WHERE complex_id = ? AND estado IN ('PENDIENTE','APROBADO')) AS puntos_venta`, [id, id]),
    query(
      `SELECT (SELECT COUNT(*) FROM orders WHERE complex_id = ? AND estado IN ('APROBADO','EN_PICKING')) AS pedidos,
              (SELECT COUNT(*) FROM transfers WHERE complex_id = ? AND estado = 'EN_PREPARACION') AS transferencias`, [id, id]),
    query(
      `SELECT sl.pasillo,
              SUM(sl.estado_operativo = 'HABILITADA' AND COALESCE(oc.o,0) > 0) AS ocupadas,
              SUM(sl.estado_operativo = 'HABILITADA' AND COALESCE(oc.o,0) = 0) AS libres,
              SUM(sl.estado_operativo <> 'HABILITADA') AS no_operativas,
              COALESCE(SUM(oc.o), 0) AS unidades
         FROM storage_locations sl
         LEFT JOIN (SELECT location_id, SUM(cantidad) AS o FROM batch_locations WHERE deleted_at IS NULL GROUP BY location_id) oc ON oc.location_id = sl.id
        WHERE sl.complex_id = ? AND sl.deleted_at IS NULL AND sl.activo = 1
        GROUP BY sl.pasillo ORDER BY sl.pasillo`, [id]),
    query(
      `SELECT 'Depósito central' AS nombre, 0 AS orden, COALESCE(SUM(bl.cantidad),0) AS unidades
         FROM batch_locations bl JOIN storage_locations sl ON sl.id = bl.location_id WHERE sl.complex_id = ? AND bl.deleted_at IS NULL
       UNION ALL
       SELECT CONCAT(pos.codigo, ' · ', pos.nombre), 1, COALESCE(SUM(ps.stock_actual),0)
         FROM points_of_sale pos LEFT JOIN pos_stock ps ON ps.point_of_sale_id = pos.id
        WHERE pos.complex_id = ? AND pos.activo = 1 GROUP BY pos.id
       ORDER BY orden, nombre`, [id, id]),
    query(
      `SELECT LEAST(GREATEST(FLOOR(DATEDIFF(b.fecha_vencimiento, CURDATE()) / 7), -1), 8) AS semana, SUM(bl.cantidad) AS unidades
         FROM batch_locations bl JOIN inventory_batches b ON b.id = bl.batch_id JOIN storage_locations sl ON sl.id = bl.location_id
        WHERE sl.complex_id = ? AND bl.deleted_at IS NULL AND bl.cantidad > 0 AND b.fecha_vencimiento IS NOT NULL
          AND b.fecha_vencimiento < CURDATE() + INTERVAL 8 WEEK
        GROUP BY semana ORDER BY semana`, [id]),
    query(
      `SELECT DATE(created_at) AS dia,
              SUM(IF(cantidad > 0 AND tipo IN ('INGRESO','AJUSTE'), cantidad, 0)) AS entradas,
              SUM(IF(cantidad < 0 AND tipo IN ('EGRESO','TRANSFERENCIA','AJUSTE') AND (observacion IS NULL OR observacion NOT LIKE 'Reubicaci%' AND observacion NOT LIKE 'Reabastecimiento%'), -cantidad, 0)) AS salidas
         FROM stock_movements
        WHERE complex_id = ? AND point_of_sale_id IS NULL AND created_at >= CURDATE() - INTERVAL 13 DAY
        GROUP BY DATE(created_at) ORDER BY dia`, [id]),
  ]);

  // Serie diaria continua (días sin movimiento = 0) para que el eje temporal no tenga huecos
  const byDay = new Map(flujo.map((f) => [String(f.dia).slice(0, 10), f]));
  const dias = Array.from({ length: 14 }, (_, i) => {
    const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() - 13 + i);
    // Clave en fecha LOCAL (igual que DATE(created_at) de MySQL); toISOString usaría UTC
    const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    return { dia: k, entradas: Number(byDay.get(k)?.entradas || 0), salidas: Number(byDay.get(k)?.salidas || 0) };
  });
  const semMap = new Map(vencSemanas.map((v) => [Number(v.semana), Number(v.unidades)]));
  const semanas = [-1, 0, 1, 2, 3, 4, 5, 6, 7].map((s) => ({ semana: s, unidades: semMap.get(s) || 0 }));
  const n = (o) => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k, Number(v || 0)]));

  return ({
    stock: { ...n(stock), disponible: Number(stock.total) - Number(stock.reservado) },
    vencimientos: n(venc),
    ubicaciones: n(ubic),
    reposiciones: n(tareas),
    picking: n(picking),
    porPasillo: porPasillo.map(n).map((p, i) => ({ ...p, pasillo: porPasillo[i].pasillo })),
    porUbicacion: porUbicacion.map((u) => ({ nombre: u.nombre, unidades: Number(u.unidades) })),
    vencimientosPorSemana: semanas,
    flujoDiario: dias,
  });
}

export async function globalKpis(_req, res) {
  const [row] = await query(
    `SELECT (SELECT COUNT(*) FROM complexes WHERE activo = 1) AS complejos_activos,
            (SELECT COUNT(*) FROM complexes) AS complejos,
            (SELECT COUNT(*) FROM users WHERE rol <> 'SUPER_ADMIN') AS usuarios,
            (SELECT COUNT(*) FROM orders) AS pedidos,
            (SELECT COALESCE(SUM(total),0) FROM orders) AS facturacion`,
  );
  res.json(row);
}
