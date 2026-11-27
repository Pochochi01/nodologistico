-- =====================================================================
-- 006 · Compatibilidad: cada punto de venta existente sin cajas recibe "Caja 1",
--       para que pueda operar el POS sin configuración previa. Idempotente.
-- =====================================================================
INSERT IGNORE INTO cash_registers (point_of_sale_id, codigo, nombre)
SELECT pos.id, 'C1', 'Caja 1' FROM points_of_sale pos
 WHERE NOT EXISTS (SELECT 1 FROM cash_registers r WHERE r.point_of_sale_id = pos.id);
