-- =====================================================================
-- 002 · F0 Cimientos: configuración logística por complejo, RBAC configurable,
--       auditoría inmutable con valor anterior/nuevo, soft delete de proveedores.
-- Aditiva y compatible: los usuarios existentes reciben un rol equivalente a sus permisos actuales.
-- =====================================================================

-- ---------- Configuración por complejo (1:1 con el complejo → columnas, no tabla aparte)
ALTER TABLE complexes
  ADD COLUMN inventory_rotation_method ENUM('FIFO','FEFO') NOT NULL DEFAULT 'FEFO' AFTER ubicacion,
  ADD COLUMN bloquear_productos_vencidos TINYINT(1) NOT NULL DEFAULT 1 AFTER inventory_rotation_method,
  ADD COLUMN auth_code_minutos SMALLINT UNSIGNED NOT NULL DEFAULT 10 AFTER bloquear_productos_vencidos,
  ADD CONSTRAINT ck_complex_auth_minutos CHECK (auth_code_minutos BETWEEN 1 AND 1440);

-- ---------- RBAC: catálogo de permisos (global), roles por complejo, plantillas globales
CREATE TABLE permissions (
  codigo       VARCHAR(50)  PRIMARY KEY,
  modulo       VARCHAR(40)  NOT NULL,
  descripcion  VARCHAR(160) NOT NULL
) ENGINE=InnoDB;

-- complex_id NULL = plantilla del sistema (se copia a cada complejo). ambito restringe a qué usuarios se asigna.
CREATE TABLE roles (
  id           INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  complex_id   INT UNSIGNED NULL,
  nombre       VARCHAR(60)  NOT NULL,
  descripcion  VARCHAR(255) NULL,
  ambito       ENUM('DEPOSITO','PUNTO_VENTA','TODOS') NOT NULL DEFAULT 'TODOS',
  es_sistema   TINYINT(1) NOT NULL DEFAULT 0 COMMENT '1 = protegido (no editable ni eliminable)',
  activo       TINYINT(1) NOT NULL DEFAULT 1,
  deleted_at   TIMESTAMP NULL,
  created_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_role_complex_nombre (complex_id, nombre),
  CONSTRAINT fk_roles_complex FOREIGN KEY (complex_id) REFERENCES complexes(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE role_permissions (
  role_id          INT UNSIGNED NOT NULL,
  permission_code  VARCHAR(50)  NOT NULL,
  PRIMARY KEY (role_id, permission_code),
  CONSTRAINT fk_rp_role FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE,
  CONSTRAINT fk_rp_perm FOREIGN KEY (permission_code) REFERENCES permissions(codigo) ON DELETE CASCADE
) ENGINE=InnoDB;

ALTER TABLE users
  ADD COLUMN role_id INT UNSIGNED NULL AFTER rol,
  ADD KEY ix_users_role (role_id),
  ADD CONSTRAINT fk_users_role FOREIGN KEY (role_id) REFERENCES roles(id);

INSERT INTO permissions (codigo, modulo, descripcion) VALUES
  -- existentes (antes en código)
  ('transfers.view_all',        'Transferencias', 'Ver todas las transferencias del complejo'),
  ('transfers.view_own',        'Transferencias', 'Ver transferencias del propio punto de venta'),
  ('transfers.request',         'Transferencias', 'Crear pedidos de punto de venta'),
  ('transfers.replenish',       'Transferencias', 'Crear reposiciones desde el depósito'),
  ('transfers.approve',         'Transferencias', 'Aprobar pedidos de punto de venta'),
  ('transfers.prepare',         'Transferencias', 'Preparar transferencias'),
  ('transfers.dispatch',        'Transferencias', 'Despachar transferencias'),
  ('transfers.receive',         'Transferencias', 'Confirmar recepción en punto de venta'),
  ('transfers.close',           'Transferencias', 'Cerrar transferencias recibidas'),
  ('transfers.cancel',          'Transferencias', 'Cancelar transferencias no despachadas'),
  ('pos.manage',                'Puntos de venta', 'Alta y edición de puntos de venta'),
  ('pos.stock.view',            'Puntos de venta', 'Ver stock de puntos de venta'),
  ('pos.stock.levels',          'Puntos de venta', 'Definir stock mínimo y óptimo'),
  ('replenishment.suggestions', 'Transferencias', 'Ver sugerencias de reposición a puntos de venta'),
  ('movements.view',            'Inventario', 'Ver movimientos de stock'),
  -- nuevos (nombres del requerimiento entre paréntesis)
  ('logistica.configurar',      'Configuración', 'Configurar política FIFO/FEFO y parámetros logísticos'),
  ('racks.gestionar',           'Depósito', 'Gestionar racks y ubicaciones (gestionar_racks)'),
  ('inventario.gestionar',      'Inventario', 'Recepción, ajustes y reubicación de stock (gestionar_inventario)'),
  ('costos.ver',                'Inventario', 'Ver costos y valorización (ver_costos)'),
  ('roles.gestionar',           'Administración', 'Gestionar roles y permisos'),
  ('usuarios.gestionar',        'Administración', 'Gestionar usuarios del complejo'),
  ('auditoria.ver',             'Administración', 'Consultar la auditoría'),
  ('autorizacion.generar',      'Administración', 'Generar códigos de autorización administrativa'),
  ('ventas.crear',              'Ventas', 'Registrar ventas en POS (crear_venta)'),
  ('ventas.editar',             'Ventas', 'Editar ventas abiertas (editar_venta)'),
  ('ventas.anular',             'Ventas', 'Anular ventas, total o parcialmente (anular_venta)'),
  ('ventas.rapida',             'Ventas', 'Venta rápida a cliente ocasional (VENTA_RAPIDA)'),
  ('clientes.crear',            'Clientes', 'Crear clientes (crear_cliente)'),
  ('clientes.editar',           'Clientes', 'Editar clientes (editar_cliente)'),
  ('pagos.gestionar',           'Clientes', 'Registrar pagos y cuenta corriente (gestionar_pagos)');

-- Plantillas del sistema
INSERT INTO roles (complex_id, nombre, descripcion, ambito, es_sistema) VALUES
  (NULL, 'Administrador General', 'Acceso total al complejo', 'TODOS', 1),
  (NULL, 'Supervisor', 'Supervisión operativa y comercial, sin anulaciones ni configuración', 'TODOS', 0),
  (NULL, 'Encargado Depósito', 'Gestión completa del depósito y abastecimiento', 'DEPOSITO', 0),
  (NULL, 'Operario Picking', 'Preparación y despacho', 'DEPOSITO', 0),
  (NULL, 'Repositor', 'Reposición y consulta de stock', 'DEPOSITO', 0),
  (NULL, 'Encargado Punto de Venta', 'Pedidos al depósito, recepción, stock y ventas del punto de venta', 'PUNTO_VENTA', 0),
  (NULL, 'Cajero', 'Cobro y ventas en caja', 'PUNTO_VENTA', 0),
  (NULL, 'Vendedor', 'Ventas y alta de clientes', 'PUNTO_VENTA', 0);

INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, p.codigo FROM roles r JOIN permissions p
 WHERE r.complex_id IS NULL AND (
   r.nombre = 'Administrador General'
   OR (r.nombre = 'Supervisor' AND p.codigo NOT IN ('ventas.anular','roles.gestionar','logistica.configurar','autorizacion.generar'))
   OR (r.nombre = 'Encargado Depósito' AND p.codigo IN ('transfers.view_all','transfers.replenish','transfers.approve','transfers.prepare',
        'transfers.dispatch','transfers.close','transfers.cancel','replenishment.suggestions','movements.view','pos.stock.view',
        'racks.gestionar','inventario.gestionar','costos.ver'))
   OR (r.nombre = 'Operario Picking' AND p.codigo IN ('transfers.view_all','transfers.prepare','transfers.dispatch','movements.view','pos.stock.view'))
   OR (r.nombre = 'Repositor' AND p.codigo IN ('transfers.view_all','replenishment.suggestions','movements.view','pos.stock.view','inventario.gestionar'))
   OR (r.nombre = 'Encargado Punto de Venta' AND p.codigo IN ('transfers.view_own','transfers.request','transfers.receive','transfers.cancel',
        'pos.stock.view','pos.stock.levels','movements.view','ventas.crear','ventas.editar','ventas.rapida','clientes.crear','clientes.editar','pagos.gestionar'))
   OR (r.nombre = 'Cajero' AND p.codigo IN ('transfers.view_own','pos.stock.view','ventas.crear','clientes.crear','pagos.gestionar'))
   OR (r.nombre = 'Vendedor' AND p.codigo IN ('transfers.view_own','pos.stock.view','ventas.crear','ventas.rapida','clientes.crear'))
 );

-- Copia de plantillas a cada complejo existente (los complejos nuevos lo hacen vía services/rbac.js)
INSERT INTO roles (complex_id, nombre, descripcion, ambito, es_sistema)
SELECT c.id, t.nombre, t.descripcion, t.ambito, t.es_sistema FROM complexes c JOIN roles t ON t.complex_id IS NULL;
INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, tp.permission_code
  FROM roles r JOIN roles t ON t.complex_id IS NULL AND t.nombre = r.nombre
  JOIN role_permissions tp ON tp.role_id = t.id
 WHERE r.complex_id IS NOT NULL;

-- Asignación equivalente a los permisos que cada usuario tenía (compatibilidad exacta)
UPDATE users u JOIN roles r ON r.complex_id = u.complex_id
   SET u.role_id = r.id
 WHERE (u.rol = 'ADMIN_COMPLEJO' AND r.nombre = 'Administrador General')
    OR (u.rol = 'OPERARIO'       AND r.nombre = 'Encargado Depósito')
    OR (u.rol = 'PUNTO_VENTA'    AND r.nombre = 'Encargado Punto de Venta');

-- ---------- Auditoría: valor anterior/nuevo explícitos e inmutabilidad
ALTER TABLE audit_log
  ADD COLUMN valor_anterior JSON NULL AFTER estado_nuevo,
  ADD COLUMN valor_nuevo    JSON NULL AFTER valor_anterior;

CREATE TRIGGER trg_audit_no_update BEFORE UPDATE ON audit_log FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'audit_log es inmutable: no se permiten modificaciones';
CREATE TRIGGER trg_audit_no_delete BEFORE DELETE ON audit_log FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'audit_log es inmutable: no se permiten eliminaciones';

-- ---------- Soft delete de proveedores (antes: DELETE físico)
ALTER TABLE providers ADD COLUMN deleted_at TIMESTAMP NULL;
