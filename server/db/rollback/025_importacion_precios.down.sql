-- Rollback of 025 (idempotent). The price-import history rows remain, without mode/detail (that data is lost).
--   mysql -u root -p depositos_distribucion < db/rollback/025_importacion_precios.down.sql
SET @c := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'product_imports' AND column_name = 'modo');
SET @sql := IF(@c > 0, 'ALTER TABLE product_imports DROP COLUMN modo, DROP COLUMN no_encontrados, DROP COLUMN incompletos, DROP COLUMN detalle', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
