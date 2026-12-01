-- Rollback of 018 (idempotent). Restore the previous code first: it does not check these permissions.
--   mysql -u root -p depositos_distribucion < db/rollback/018_permisos_por_modulo.down.sql
DELETE FROM role_permissions WHERE permission_code IN ('pedidos.ver', 'stock.ver', 'ubicaciones.ver', 'logistica.ver', 'productos.gestionar', 'precios.gestionar', 'proveedores.gestionar');
DELETE FROM permissions WHERE codigo IN ('pedidos.ver', 'stock.ver', 'ubicaciones.ver', 'logistica.ver', 'productos.gestionar', 'precios.gestionar', 'proveedores.gestionar');
DELETE FROM schema_migrations WHERE nombre = '018_permisos_por_modulo.sql';
