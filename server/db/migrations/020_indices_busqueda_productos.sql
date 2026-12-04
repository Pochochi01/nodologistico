-- =====================================================================
-- 020 · Indexes for the Productos screen (server-side search, filters and pagination; services/productSearch.js).
--   ix_products_complex_nombre    (complex_id, nombre_producto, id)  → list ordered by name within the complex
--                                  (page = LIMIT/OFFSET over the index, no filesort) — no category filter
--   ix_products_complex_categoria (complex_id, category_id, nombre_producto) → category filter + same order
-- Providers: product_providers already has uq_product_provider (product_id, provider_id) used by the EXISTS filter.
-- Idempotent (information_schema). Rollback: db/rollback/020_indices_busqueda_productos.down.sql
-- =====================================================================
SET @i := (SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'products' AND index_name = 'ix_products_complex_nombre');
SET @sql := IF(@i = 0, 'ALTER TABLE products ADD KEY ix_products_complex_nombre (complex_id, nombre_producto, id)', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

SET @i := (SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'products' AND index_name = 'ix_products_complex_categoria');
SET @sql := IF(@i = 0, 'ALTER TABLE products ADD KEY ix_products_complex_categoria (complex_id, category_id, nombre_producto)', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
