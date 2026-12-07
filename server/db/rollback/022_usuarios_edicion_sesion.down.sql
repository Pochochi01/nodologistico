-- Rollback of 022 (idempotent). Drops apellido / telefono (their data is lost) and sesion_version.
--   mysql -u root -p depositos_distribucion < db/rollback/022_usuarios_edicion_sesion.down.sql
SET @c := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'users' AND column_name = 'apellido');
SET @sql := IF(@c > 0, 'ALTER TABLE users DROP COLUMN apellido', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
SET @c := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'users' AND column_name = 'telefono');
SET @sql := IF(@c > 0, 'ALTER TABLE users DROP COLUMN telefono', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
SET @c := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'users' AND column_name = 'sesion_version');
SET @sql := IF(@c > 0, 'ALTER TABLE users DROP COLUMN sesion_version', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
DELETE FROM schema_migrations WHERE nombre = '022_usuarios_edicion_sesion.sql';
