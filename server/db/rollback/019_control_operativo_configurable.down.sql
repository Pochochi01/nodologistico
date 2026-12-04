-- Rollback of 019 (idempotent). Restores the 3 removed permissions (without their previous role assignments: they had
-- no effect) and leaves the rendiciones.* grants in place (harmless). Restore the previous code first.
--   mysql -u root -p depositos_distribucion < db/rollback/019_control_operativo_configurable.down.sql
INSERT IGNORE INTO permissions (codigo, modulo, descripcion) VALUES
  ('auditoria.ver', 'Administración', 'Consultar la auditoría'),
  ('costos.ver',    'Inventario',     'Ver costos y valorización (ver_costos)'),
  ('ventas.editar', 'Ventas',         'Editar ventas abiertas (editar_venta)');
DELETE FROM schema_migrations WHERE nombre = '019_control_operativo_configurable.sql';
