-- =====================================================================
-- 027 · Provider contact data (quick creation from the product form).
--   providers.email, providers.direccion, providers.observaciones — optional.
--   CUIT stays optional only through the existing "pending data" mark (pendiente_datos = 1, CHECK
--   ck_providers_cuit_pendiente from migration 009): a provider created without CUIT is completed later.
-- No change to products / stock: the initial stock of a new product uses the existing WMS tables
-- (inventory_batches, batch_locations, stock_movements).
-- Additive and idempotent. Rollback: db/rollback/027_proveedores_contacto.down.sql
-- =====================================================================
SET @c := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'providers' AND column_name = 'email');
SET @sql := IF(@c = 0, 'ALTER TABLE providers
  ADD COLUMN email VARCHAR(160) NULL AFTER telefono,
  ADD COLUMN direccion VARCHAR(200) NULL AFTER email,
  ADD COLUMN observaciones VARCHAR(500) NULL AFTER direccion', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
