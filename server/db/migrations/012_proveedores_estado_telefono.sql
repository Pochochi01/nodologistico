-- =====================================================================
-- 012 · Providers: active/inactive status and phone.
--   - estado ACTIVO | INACTIVO (default ACTIVO): inactive ones are not offered in new forms
--     (receptions), but stay in the history (receptions keep their provider_id).
--   - telefono: normalized as +549 + area code + number (10 digits), e.g. +5491123456789.
-- Idempotent: each column is created only if it does not exist (information_schema).
-- Rollback: db/rollback/012_proveedores_estado_telefono.down.sql
-- =====================================================================

SET @t := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'providers' AND column_name = 'telefono');
SET @sql := IF(@t = 0,
  'ALTER TABLE providers ADD COLUMN telefono VARCHAR(16) NULL AFTER contacto, ADD CONSTRAINT ck_providers_telefono CHECK (telefono IS NULL OR telefono REGEXP ''^[+]549[0-9]{10}$'')',
  'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

SET @e := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'providers' AND column_name = 'estado');
SET @sql := IF(@e = 0,
  'ALTER TABLE providers ADD COLUMN estado ENUM(''ACTIVO'',''INACTIVO'') NOT NULL DEFAULT ''ACTIVO'' AFTER telefono, ADD KEY ix_providers_estado (complex_id, estado)',
  'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
