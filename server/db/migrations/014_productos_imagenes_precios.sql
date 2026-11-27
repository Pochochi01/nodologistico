-- =====================================================================
-- 014 · Advanced product edit and PV catalog ("Nuestros productos").
--   products:
--     - utilidad %  (default 0). The VAT already existed (alicuota_iva, default 21) and the cost (costo_base).
--       Only defaults are added: no sale price is recalculated (they live in product_prices).
--     - marca, observaciones: catalog data (filter by brand, detail).
--   product_images: already supported several images (main + ordered secondaries).
--     From now on deletion is physical (row + files); images soft-deleted before are
--     removed with `npm run images:cleanup` (it also deletes orphan files).
-- Idempotent (information_schema). Rollback: db/rollback/014_productos_imagenes_precios.down.sql
-- =====================================================================

SET @u := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'products' AND column_name = 'utilidad');
SET @sql := IF(@u = 0,
  'ALTER TABLE products ADD COLUMN utilidad DECIMAL(6,2) NOT NULL DEFAULT 0 AFTER alicuota_iva, ADD CONSTRAINT ck_products_utilidad CHECK (utilidad >= 0 AND utilidad <= 1000)',
  'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

SET @m := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'products' AND column_name = 'marca');
SET @sql := IF(@m = 0,
  'ALTER TABLE products ADD COLUMN marca VARCHAR(80) NULL AFTER descripcion, ADD COLUMN observaciones VARCHAR(500) NULL AFTER marca, ADD KEY ix_products_marca (complex_id, marca)',
  'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
