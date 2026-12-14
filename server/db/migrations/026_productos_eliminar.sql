-- =====================================================================
-- 026 · Permanent product deletion (Productos → "Eliminar").
--   New permission productos.eliminar (separate from productos.gestionar: deleting is irreversible).
--   Granted by default only to the "Administrador General" roles (templates included, so new complexes get it);
--   it can be given to other roles in "Roles y permisos".
-- No schema change: the deletion is allowed only when the product has no history (services/productDelete.js).
-- Idempotent (INSERT IGNORE). Rollback: db/rollback/026_productos_eliminar.down.sql
-- =====================================================================
INSERT IGNORE INTO permissions (codigo, modulo, descripcion) VALUES
  ('productos.eliminar', 'Productos', 'Eliminar productos definitivamente (solo si no tienen historial)');

INSERT IGNORE INTO role_permissions (role_id, permission_code)
SELECT r.id, 'productos.eliminar' FROM roles r WHERE r.nombre = 'Administrador General';
