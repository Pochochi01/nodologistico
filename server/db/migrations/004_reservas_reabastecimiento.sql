-- =====================================================================
-- 004 · F2: reserva de stock al aprobar pedidos, slots de picking con producto fijo,
--       tareas de reabastecimiento de ubicaciones (mín/máx), cancelación de pedidos.
-- =====================================================================

-- Reserva: el stock queda físicamente en la ubicación pero deja de estar disponible.
ALTER TABLE batch_locations
  ADD COLUMN cantidad_reservada INT NOT NULL DEFAULT 0 AFTER cantidad,
  ADD CONSTRAINT ck_bl_reserva CHECK (cantidad_reservada >= 0 AND cantidad_reservada <= cantidad);

-- Asignaciones de picking: RESERVADA (aprobado, aún en estantería) → DESCONTADA (expedido) | LIBERADA (cancelado)
-- Las asignaciones previas a esta migración ya habían descontado stock al iniciar picking.
ALTER TABLE order_item_allocations
  ADD COLUMN estado ENUM('RESERVADA','DESCONTADA','LIBERADA') NOT NULL DEFAULT 'RESERVADA' AFTER cantidad;
UPDATE order_item_allocations SET estado = 'DESCONTADA';

ALTER TABLE orders MODIFY estado ENUM('PENDIENTE','APROBADO','EN_PICKING','EXPEDIDO','CANCELADO') NOT NULL DEFAULT 'PENDIENTE';

-- Slot de picking: ubicación dedicada a un producto, con mínimo/máximo (columnas creadas en 003)
ALTER TABLE storage_locations
  ADD COLUMN product_id INT UNSIGNED NULL AFTER peso_maximo,
  ADD KEY ix_location_product (product_id),
  ADD CONSTRAINT fk_location_product FOREIGN KEY (product_id) REFERENCES products(id);

CREATE TABLE location_replenishment_tasks (
  id                 INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  complex_id         INT UNSIGNED NOT NULL,
  location_id        INT UNSIGNED NOT NULL COMMENT 'Destino (slot de picking)',
  product_id         INT UNSIGNED NOT NULL,
  cantidad_sugerida  INT NOT NULL,
  cantidad_movida    INT NOT NULL DEFAULT 0,
  estado             ENUM('PENDIENTE','COMPLETADA','CANCELADA') NOT NULL DEFAULT 'PENDIENTE',
  origen             ENUM('AUTOMATICA','MANUAL') NOT NULL DEFAULT 'AUTOMATICA',
  creada_por         INT UNSIGNED NULL,
  resuelta_por       INT UNSIGNED NULL,
  observacion        VARCHAR(255) NULL,
  created_at         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  resuelta_at        TIMESTAMP NULL,
  -- Columna generada: impide más de una tarea PENDIENTE por (ubicación, producto) sin bloquear el historial
  pendiente_key      VARCHAR(40) AS (IF(estado = 'PENDIENTE', CONCAT(location_id, ':', product_id), NULL)) STORED,
  UNIQUE KEY uq_task_pendiente (pendiente_key),
  KEY ix_task_complex_estado (complex_id, estado),
  CONSTRAINT fk_lrt_complex FOREIGN KEY (complex_id) REFERENCES complexes(id) ON DELETE CASCADE,
  CONSTRAINT fk_lrt_location FOREIGN KEY (location_id) REFERENCES storage_locations(id),
  CONSTRAINT fk_lrt_product FOREIGN KEY (product_id) REFERENCES products(id),
  CONSTRAINT fk_lrt_creada FOREIGN KEY (creada_por) REFERENCES users(id),
  CONSTRAINT fk_lrt_resuelta FOREIGN KEY (resuelta_por) REFERENCES users(id),
  CONSTRAINT ck_lrt_cantidades CHECK (cantidad_sugerida > 0 AND cantidad_movida >= 0)
) ENGINE=InnoDB;

ALTER TABLE stock_movements
  ADD COLUMN task_id INT UNSIGNED NULL AFTER transfer_id,
  ADD CONSTRAINT fk_mov_task FOREIGN KEY (task_id) REFERENCES location_replenishment_tasks(id);

-- Permisos nuevos y su asignación a plantillas y roles existentes (por nombre)
INSERT INTO permissions (codigo, modulo, descripcion) VALUES
  ('reabastecimiento.ejecutar', 'Depósito', 'Ejecutar tareas de reabastecimiento de ubicaciones'),
  ('pedidos.cancelar',          'Pedidos', 'Cancelar pedidos de clientes no expedidos (libera reservas)');

INSERT IGNORE INTO role_permissions (role_id, permission_code)
SELECT r.id, p.codigo FROM roles r JOIN permissions p
 WHERE (p.codigo = 'reabastecimiento.ejecutar' AND r.nombre IN ('Administrador General','Supervisor','Encargado Depósito','Repositor','Operario Picking'))
    OR (p.codigo = 'pedidos.cancelar'          AND r.nombre IN ('Administrador General','Supervisor','Encargado Depósito'));
