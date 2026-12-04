-- =====================================================================
-- 021 · Dependent product filters (services/productSearch.js): product_providers by provider.
--   ix_pp_provider_product (provider_id, product_id) lets the provider filter / facets resolve from the provider side
--   (measured with 11k products: provider options 58 → 37 ms, grid 43 → 29 ms). It also serves the foreign key
--   fk_prodprov_provider, so the old single-column ix_pp_provider (provider_id) becomes redundant and is dropped.
-- Idempotent (information_schema). Rollback: db/rollback/021_indice_proveedor_producto.down.sql
-- =====================================================================
SET @i := (SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'product_providers' AND index_name = 'ix_pp_provider_product');
SET @sql := IF(@i = 0, 'ALTER TABLE product_providers ADD KEY ix_pp_provider_product (provider_id, product_id)', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

SET @i := (SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'product_providers' AND index_name = 'ix_pp_provider');
SET @sql := IF(@i > 0, 'ALTER TABLE product_providers DROP KEY ix_pp_provider', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
