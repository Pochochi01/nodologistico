-- Rollback of 021 (idempotent): restores the single-column index first (the foreign key needs one), then drops the new one.
--   mysql -u root -p depositos_distribucion < db/rollback/021_indice_proveedor_producto.down.sql
SET @i := (SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'product_providers' AND index_name = 'ix_pp_provider');
SET @sql := IF(@i = 0, 'ALTER TABLE product_providers ADD KEY ix_pp_provider (provider_id)', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
SET @i := (SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'product_providers' AND index_name = 'ix_pp_provider_product');
SET @sql := IF(@i > 0, 'ALTER TABLE product_providers DROP KEY ix_pp_provider_product', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
DELETE FROM schema_migrations WHERE nombre = '021_indice_proveedor_producto.sql';
