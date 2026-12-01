-- =====================================================================
-- 018 · One permission per module (menu, route guards and API driven by the CURRENT permissions).
--   Modules that until now were only gated by the user scope get their own permission. To keep exactly the access
--   every role has today, each new permission is granted to the roles whose scope already reached that module
--   (ambito TODOS / DEPOSITO: administrators and depot staff). From now on they can be revoked per role in
--   "Roles y permisos", and the change applies to the menu, the routes and the API.
--   Templates (complex_id NULL) are included: new complexes copy them (services/rbac.js ensureComplexRoles).
-- Idempotent (INSERT IGNORE). Rollback: db/rollback/018_permisos_por_modulo.down.sql
-- =====================================================================
INSERT IGNORE INTO permissions (codigo, modulo, descripcion) VALUES
  ('pedidos.ver',            'Pedidos',        'Ver y preparar pedidos de clientes (pedidos, picking)'),
  ('stock.ver',              'Inventario',     'Ver stock y lotes del depósito'),
  ('ubicaciones.ver',        'Depósito',       'Ver racks y ubicaciones'),
  ('logistica.ver',          'Depósito',       'Ver el panel logístico'),
  ('productos.gestionar',    'Productos',      'Alta y edición de productos e imágenes'),
  ('precios.gestionar',      'Productos',      'Listas de precios, canales y descuentos por volumen'),
  ('proveedores.gestionar',  'Productos',      'Alta, edición y baja de proveedores');

INSERT IGNORE INTO role_permissions (role_id, permission_code)
SELECT r.id, p.codigo FROM roles r JOIN permissions p
 WHERE r.ambito IN ('TODOS', 'DEPOSITO')
   AND p.codigo IN ('pedidos.ver', 'stock.ver', 'ubicaciones.ver', 'logistica.ver',
                    'productos.gestionar', 'precios.gestionar', 'proveedores.gestionar');
