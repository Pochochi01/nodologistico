-- Rollback of 026 (idempotent): removes the permission and its grants. Deleted products are not restored.
--   mysql -u root -p depositos_distribucion < db/rollback/026_productos_eliminar.down.sql
DELETE FROM role_permissions WHERE permission_code = 'productos.eliminar';
DELETE FROM permissions WHERE codigo = 'productos.eliminar';
