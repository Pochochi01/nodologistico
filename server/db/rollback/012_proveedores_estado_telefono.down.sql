-- Rollback of 012 (idempotent). Phones and statuses are lost; providers are not deleted.
--   mysql -u root -p depositos_distribucion < db/rollback/012_proveedores_estado_telefono.down.sql
SET @t := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'providers' AND column_name = 'telefono');
SET @sql := IF(@t > 0, 'ALTER TABLE providers DROP CHECK ck_providers_telefono, DROP COLUMN telefono', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

SET @e := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'providers' AND column_name = 'estado');
SET @sql := IF(@e > 0, 'ALTER TABLE providers DROP INDEX ix_providers_estado, DROP COLUMN estado', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

DELETE FROM schema_migrations WHERE nombre = '012_proveedores_estado_telefono.sql';
