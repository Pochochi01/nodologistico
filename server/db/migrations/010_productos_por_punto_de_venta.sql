-- =====================================================================
-- 010 · Products assigned per point of sale.
--   A PUNTO_VENTA user only sees and operates on the products assigned to its PV.
--   The assignment lives in pos_stock (one row per PV × product, which already existed for stock and
--   levels) with the asignado flag. This avoids a second table duplicating the PV×product key.
--
--   Assigned = pos_stock row with asignado = 1. It is created/reactivated when:
--     - the admin assigns it (Puntos de venta → Productos),
--     - the depot sends it to the PV (REPOSICION_DEPOSITO) or stock enters the PV,
--     - the admin sets min/optimal levels for that product at the PV.
--   It is unassigned (asignado = 0) only while the PV has no stock of that product.
--
--   Backfill (preserves current behavior for what each PV already handles):
--     - existing pos_stock rows → asignado = 1 (column default);
--     - products in open transfers to a PV without a pos_stock row → assigned with stock 0.
--   Rollback: db/rollback/010_productos_por_punto_de_venta.down.sql
-- =====================================================================

ALTER TABLE pos_stock
  ADD COLUMN asignado TINYINT(1) NOT NULL DEFAULT 1 AFTER stock_optimo,
  ADD KEY ix_pos_stock_asignados (point_of_sale_id, asignado, product_id);

INSERT IGNORE INTO pos_stock (point_of_sale_id, product_id, stock_actual, asignado)
SELECT DISTINCT t.point_of_sale_id, ti.product_id, 0, 1
  FROM transfers t
  JOIN transfer_items ti ON ti.transfer_id = t.id
 WHERE t.estado NOT IN ('CERRADO', 'CANCELADO');
