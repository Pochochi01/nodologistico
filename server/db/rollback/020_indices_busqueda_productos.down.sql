-- Rollback of 020 (idempotent): only indexes, no data.
--   mysql -u root -p depositos_distribucion < db/rollback/020_indices_busqueda_productos.down.sql
SET @i := (SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'products' AND index_name = 'ix_products_complex_nombre');
SET @sql := IF(@i > 0, 'ALTER TABLE products DROP INDEX ix_products_complex_nombre', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
SET @i := (SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'products' AND index_name = 'ix_products_complex_categoria');
SET @sql := IF(@i > 0, 'ALTER TABLE products DROP INDEX ix_products_complex_categoria', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
DELETE FROM schema_migrations WHERE nombre = '020_indices_busqueda_productos.sql';
