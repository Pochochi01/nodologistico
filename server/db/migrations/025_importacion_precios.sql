-- =====================================================================
-- 025 · Price update import ("Importar artículos" → mode "Actualizar precios").
--   product_imports.modo            ARTICULOS (existing create/update import) | PRECIOS (price-only update)
--   product_imports.no_encontrados  rows whose categoria + proveedor + codigo + articulo did not match a product
--   product_imports.incompletos     rows missing one of those four fields
--   product_imports.detalle         JSON with the result of every row (export / later review of the import)
-- No new indexes: the matching is done in memory after a few queries per complex that already use
-- uq (complex_id, sku), ix_products_category, uq_product_provider and the product_prices key.
-- Additive and idempotent. Rollback: db/rollback/025_importacion_precios.down.sql
-- =====================================================================
SET @c := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'product_imports' AND column_name = 'modo');
SET @sql := IF(@c = 0, 'ALTER TABLE product_imports
  ADD COLUMN modo ENUM(''ARTICULOS'',''PRECIOS'') NOT NULL DEFAULT ''ARTICULOS'' AFTER user_id,
  ADD COLUMN no_encontrados INT UNSIGNED NOT NULL DEFAULT 0 AFTER errores,
  ADD COLUMN incompletos INT UNSIGNED NOT NULL DEFAULT 0 AFTER no_encontrados,
  ADD COLUMN detalle MEDIUMTEXT NULL AFTER precios', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
