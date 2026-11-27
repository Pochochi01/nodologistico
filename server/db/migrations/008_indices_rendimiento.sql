-- =====================================================================
-- 008 · F5: índices detectados por el benchmark de volumen (scripts/bench.mjs).
-- =====================================================================
-- Búsqueda de stock por lote ("empieza con"): el único índice era (product_id, numero_lote)
CREATE INDEX ix_batch_lote ON inventory_batches (numero_lote);
-- Búsqueda de productos por SKU dentro del complejo (prefijo)
CREATE INDEX ix_products_complex_sku_activo ON products (complex_id, activo, nombre_producto);
