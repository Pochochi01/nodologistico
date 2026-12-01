-- Rollback of 016 (idempotent). WARNING: deletes the registered expenses (cash_expenses) and the per-session link of reviews.
-- The receipt image files stay on disk (remove them with `npm run images:cleanup` AFTER restoring the previous code).
--   mysql -u root -p depositos_distribucion < db/rollback/016_gastos_caja_control_por_sesion.down.sql
DROP TRIGGER IF EXISTS trg_exp_open_ins;
DROP TRIGGER IF EXISTS trg_exp_open_upd;
DROP TRIGGER IF EXISTS trg_exp_open_del;
DROP TABLE IF EXISTS cash_expenses;
-- ck_ctrl_ventas references total_gastos: drop it first. ck_ctrl_montos (015) is not restored: reviews with a negative
-- collection may exist after 016.
SET @k := (SELECT COUNT(*) FROM information_schema.check_constraints WHERE constraint_schema = DATABASE() AND constraint_name = 'ck_ctrl_ventas');
SET @sql := IF(@k > 0, 'ALTER TABLE pos_controls DROP CHECK ck_ctrl_ventas', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
SET @c := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'pos_controls' AND column_name = 'cash_session_id');
SET @sql := IF(@c > 0, 'ALTER TABLE pos_controls DROP FOREIGN KEY fk_ctrl_session, DROP INDEX ix_ctrl_session, DROP COLUMN cash_session_id, DROP COLUMN total_gastos', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
SET @c := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'cash_sessions' AND column_name = 'total_gastos');
SET @sql := IF(@c > 0, 'ALTER TABLE cash_sessions DROP COLUMN total_gastos', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
SET @i := (SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'cash_sessions' AND index_name = 'ix_session_cerrada');
SET @sql := IF(@i > 0, 'ALTER TABLE cash_sessions DROP INDEX ix_session_cerrada', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
DELETE FROM role_permissions WHERE permission_code = 'gastos.gestionar';
DELETE FROM permissions WHERE codigo = 'gastos.gestionar';
DELETE FROM schema_migrations WHERE nombre = '016_gastos_caja_control_por_sesion.sql';
