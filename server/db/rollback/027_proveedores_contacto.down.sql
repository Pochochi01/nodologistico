-- Rollback of 027 (idempotent). The provider email, address and notes are lost.
--   mysql -u root -p depositos_distribucion < db/rollback/027_proveedores_contacto.down.sql
SET @c := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'providers' AND column_name = 'email');
SET @sql := IF(@c > 0, 'ALTER TABLE providers DROP COLUMN email, DROP COLUMN direccion, DROP COLUMN observaciones', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
