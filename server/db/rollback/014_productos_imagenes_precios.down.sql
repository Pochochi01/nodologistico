-- Rollback of 014 (idempotent). The profit margin, brand and notes are lost; images and prices are not touched.
--   mysql -u root -p depositos_distribucion < db/rollback/014_productos_imagenes_precios.down.sql
SET @u := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'products' AND column_name = 'utilidad');
SET @sql := IF(@u > 0, 'ALTER TABLE products DROP CHECK ck_products_utilidad, DROP COLUMN utilidad', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
SET @m := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'products' AND column_name = 'marca');
SET @sql := IF(@m > 0, 'ALTER TABLE products DROP INDEX ix_products_marca, DROP COLUMN observaciones, DROP COLUMN marca', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
DELETE FROM schema_migrations WHERE nombre = '014_productos_imagenes_precios.sql';
