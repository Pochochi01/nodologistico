-- Rollback of 015 (idempotent). WARNING: deletes the review history (pos_controls). The audit_log entries remain.
--   mysql -u root -p depositos_distribucion < db/rollback/015_control_rendiciones.down.sql
DROP TRIGGER IF EXISTS trg_ctrl_no_update;
DROP TRIGGER IF EXISTS trg_ctrl_no_delete;
DROP TRIGGER IF EXISTS trg_ctrli_no_update;
DROP TRIGGER IF EXISTS trg_ctrli_no_delete;
DROP TABLE IF EXISTS pos_control_items;
DROP TABLE IF EXISTS pos_controls;
DELETE FROM role_permissions WHERE permission_code IN ('rendiciones.ver', 'rendiciones.revisar');
DELETE FROM permissions WHERE codigo IN ('rendiciones.ver', 'rendiciones.revisar');
DELETE FROM schema_migrations WHERE nombre = '015_control_rendiciones.sql';
