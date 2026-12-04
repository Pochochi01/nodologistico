-- =====================================================================
-- 019 · Control operativo driven by permissions + removal of orphan permissions.
--
--  1. Control operativo is now opened with rendiciones.ver / rendiciones.revisar (before: every user of the
--     administrator scope, and the permissions were ignored). To keep the current access, both permissions are
--     granted to every role assigned to an administrator user and to every role of scope TODOS (templates included).
--     From now on the permission can be granted to depot roles (Encargado Depósito → menu "Control operativo").
--  2. Orphan permissions (no code checks them; assigning them had no effect): auditoria.ver, costos.ver,
--     ventas.editar. role_permissions rows are removed by ON DELETE CASCADE.
-- Idempotent. Rollback: db/rollback/019_control_operativo_configurable.down.sql
-- =====================================================================
INSERT IGNORE INTO permissions (codigo, modulo, descripcion) VALUES
  ('rendiciones.ver',     'Control operativo', 'Ver el control operativo y las rendiciones de los puntos de venta'),
  ('rendiciones.revisar', 'Control operativo', 'Registrar revisiones: aprobar, observar o rechazar rendiciones');

INSERT IGNORE INTO role_permissions (role_id, permission_code)
SELECT DISTINCT r.id, p.codigo FROM roles r JOIN permissions p ON p.codigo IN ('rendiciones.ver', 'rendiciones.revisar')
 WHERE r.ambito = 'TODOS'
    OR r.id IN (SELECT role_id FROM users WHERE rol = 'ADMIN_COMPLEJO' AND role_id IS NOT NULL);

DELETE FROM permissions WHERE codigo IN ('auditoria.ver', 'costos.ver', 'ventas.editar');
