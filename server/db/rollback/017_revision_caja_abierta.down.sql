-- Rollback of 017 (idempotent). Partial counts of open sessions become indistinguishable from final reviews.
--   mysql -u root -p depositos_distribucion < db/rollback/017_revision_caja_abierta.down.sql
SET @c := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'pos_controls' AND column_name = 'sesion_abierta');
SET @sql := IF(@c > 0, 'ALTER TABLE pos_controls DROP COLUMN sesion_abierta', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
DELETE FROM schema_migrations WHERE nombre = '017_revision_caja_abierta.sql';
