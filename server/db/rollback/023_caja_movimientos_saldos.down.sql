-- Rollback of 023 (idempotent). Drops cash_movements (its rows are lost) and the closing snapshot columns.
--   mysql -u root -p depositos_distribucion < db/rollback/023_caja_movimientos_saldos.down.sql
DROP TABLE IF EXISTS cash_movements;
SET @c := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'cash_sessions' AND column_name = 'total_ventas_efectivo');
SET @sql := IF(@c > 0, 'ALTER TABLE cash_sessions DROP COLUMN total_ventas_efectivo, DROP COLUMN total_ingresos, DROP COLUMN total_retiros, DROP COLUMN diferencia_cierre', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
DELETE FROM schema_migrations WHERE nombre = '023_caja_movimientos_saldos.sql';
