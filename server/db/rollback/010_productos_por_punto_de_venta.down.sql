-- =====================================================================
-- Rollback of 010 · products per point of sale (idempotent: can be run more than once).
--   mysql -u root -p depositos_distribucion < db/rollback/010_productos_por_punto_de_venta.down.sql
-- Effect: every PV sees the full catalog again (the previous behavior). The pos_stock rows created
-- by the backfill (stock 0) are harmless and are kept: the previous code already created them on demand.
-- Deploy the previous version of the code BEFORE running it (the current one uses pos_stock.asignado).
-- =====================================================================

SET @has_col := (SELECT COUNT(*) FROM information_schema.columns
                  WHERE table_schema = DATABASE() AND table_name = 'pos_stock' AND column_name = 'asignado');
SET @sql := IF(@has_col > 0, 'ALTER TABLE pos_stock DROP INDEX ix_pos_stock_asignados, DROP COLUMN asignado', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

DELETE FROM schema_migrations WHERE nombre = '010_productos_por_punto_de_venta.sql';
