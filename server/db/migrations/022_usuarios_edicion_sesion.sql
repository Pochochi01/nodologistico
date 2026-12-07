-- =====================================================================
-- 022 · Users module: full edition + definitive deletion + immediate session revocation.
--   apellido / telefono   optional profile fields editable from Usuarios (nombre keeps working as before)
--   sesion_version        incremented when the password, scope or POS of a user changes, or when it is deactivated:
--                         the JWT carries it (sv) and attachPermissions rejects tokens of an older version (401)
-- Idempotent (information_schema). Rollback: db/rollback/022_usuarios_edicion_sesion.down.sql
-- =====================================================================
SET @c := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'users' AND column_name = 'apellido');
SET @sql := IF(@c = 0, 'ALTER TABLE users ADD COLUMN apellido VARCHAR(120) NULL AFTER nombre', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
SET @c := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'users' AND column_name = 'telefono');
SET @sql := IF(@c = 0, 'ALTER TABLE users ADD COLUMN telefono VARCHAR(40) NULL AFTER email', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
SET @c := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'users' AND column_name = 'sesion_version');
SET @sql := IF(@c = 0, 'ALTER TABLE users ADD COLUMN sesion_version INT UNSIGNED NOT NULL DEFAULT 0', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
