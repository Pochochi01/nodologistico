-- =====================================================================
-- 011 · Goods re-entry Point of sale → Depot, and new replenishment states.
--   - product_returns / product_return_items: each re-entry (header + lines) with origin PV, destination depot
--     (complex), reason, user and, for the "by replenishment" mode, the original transfer.
--   - return_reasons: configurable reasons. System ones (complex_id NULL) + each complex's own.
--   - transfer_items.cantidad_devuelta: units of the transfer returned to the depot (≤ received).
--   - transfers.estado: + PARCIALMENTE_DEVUELTO, DEVUELTO (updated automatically by the re-entries).
--   - stock_movements: types DEVOLUCION (return of a replenishment) and REINGRESO (by article) + return_id.
--   - Permissions: reingresos.crear, reingresos.ver, reingresos.motivos, deposito.stock.consultar.
-- Compatible with existing data: only adds ENUM values, columns with defaults and new tables.
-- Rollback: db/rollback/011_reingresos.down.sql
-- =====================================================================

ALTER TABLE transfers
  MODIFY estado ENUM('BORRADOR','PENDIENTE','APROBADO','EN_PREPARACION','DESPACHADO','RECIBIDO',
                     'PARCIALMENTE_DEVUELTO','DEVUELTO','CERRADO','CANCELADO') NOT NULL;

ALTER TABLE transfer_items
  ADD COLUMN cantidad_devuelta INT NOT NULL DEFAULT 0 AFTER cantidad_recibida,
  ADD CONSTRAINT ck_ti_devuelta CHECK (cantidad_devuelta >= 0 AND cantidad_devuelta <= COALESCE(cantidad_recibida, 0));

CREATE TABLE return_reasons (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  complex_id  INT UNSIGNED NULL COMMENT 'NULL = system reason (all complexes)',
  codigo      VARCHAR(30)  NOT NULL,
  nombre      VARCHAR(80)  NOT NULL,
  requiere_observacion TINYINT(1) NOT NULL DEFAULT 0,
  activo      TINYINT(1)   NOT NULL DEFAULT 1,
  orden       SMALLINT     NOT NULL DEFAULT 100,
  created_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_reason (complex_id, codigo),
  CONSTRAINT fk_reason_complex FOREIGN KEY (complex_id) REFERENCES complexes(id) ON DELETE CASCADE
) ENGINE=InnoDB;

INSERT INTO return_reasons (complex_id, codigo, nombre, requiere_observacion, orden) VALUES
  (NULL, 'EXCESO_STOCK',     'Exceso de stock',        0, 10),
  (NULL, 'NO_VENDIDO',       'Producto no vendido',    0, 20),
  (NULL, 'ERROR_REPOSICION', 'Error de reposición',    0, 30),
  (NULL, 'DISCONTINUADO',    'Producto discontinuado', 0, 40),
  (NULL, 'OTRO',             'Otro',                   1, 90);

CREATE TABLE product_returns (
  id                INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  complex_id        INT UNSIGNED NOT NULL COMMENT 'Destination depot',
  numero            VARCHAR(20)  NOT NULL,
  modalidad         ENUM('ARTICULO','REPOSICION') NOT NULL,
  point_of_sale_id  INT UNSIGNED NOT NULL COMMENT 'Origin',
  transfer_id       INT UNSIGNED NULL COMMENT 'Original replenishment (REPOSICION mode)',
  reason_id         INT UNSIGNED NOT NULL,
  observaciones     VARCHAR(1000) NULL,
  user_id           INT UNSIGNED NOT NULL,
  unidades          INT NOT NULL,
  created_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_return_numero (complex_id, numero),
  KEY ix_return_fecha (complex_id, created_at),
  KEY ix_return_pos (point_of_sale_id, created_at),
  KEY ix_return_transfer (transfer_id),
  CONSTRAINT fk_ret_complex  FOREIGN KEY (complex_id) REFERENCES complexes(id) ON DELETE CASCADE,
  CONSTRAINT fk_ret_pos      FOREIGN KEY (point_of_sale_id) REFERENCES points_of_sale(id) ON DELETE RESTRICT,
  CONSTRAINT fk_ret_transfer FOREIGN KEY (transfer_id) REFERENCES transfers(id) ON DELETE RESTRICT,
  CONSTRAINT fk_ret_reason   FOREIGN KEY (reason_id) REFERENCES return_reasons(id) ON DELETE RESTRICT,
  CONSTRAINT fk_ret_user     FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT ck_ret_modalidad CHECK ((modalidad = 'REPOSICION') = (transfer_id IS NOT NULL)),
  CONSTRAINT ck_ret_unidades CHECK (unidades > 0)
) ENGINE=InnoDB;

CREATE TABLE product_return_items (
  id                INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  return_id         INT UNSIGNED NOT NULL,
  product_id        INT UNSIGNED NOT NULL,
  cantidad          INT NOT NULL,
  transfer_item_id  INT UNSIGNED NULL,
  batch_id          INT UNSIGNED NOT NULL COMMENT 'Batch that receives the units in the depot',
  location_id       INT UNSIGNED NOT NULL COMMENT 'Depot location',
  UNIQUE KEY uq_return_product (return_id, product_id),
  KEY ix_return_item_product (product_id),
  CONSTRAINT fk_reti_return   FOREIGN KEY (return_id) REFERENCES product_returns(id) ON DELETE CASCADE,
  CONSTRAINT fk_reti_product  FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE RESTRICT,
  CONSTRAINT fk_reti_titem    FOREIGN KEY (transfer_item_id) REFERENCES transfer_items(id) ON DELETE RESTRICT,
  CONSTRAINT fk_reti_batch    FOREIGN KEY (batch_id) REFERENCES inventory_batches(id) ON DELETE RESTRICT,
  CONSTRAINT fk_reti_location FOREIGN KEY (location_id) REFERENCES storage_locations(id) ON DELETE RESTRICT,
  CONSTRAINT ck_reti_cantidad CHECK (cantidad > 0)
) ENGINE=InnoDB;

ALTER TABLE stock_movements
  MODIFY tipo ENUM('INGRESO','EGRESO','TRANSFERENCIA','AJUSTE','DEVOLUCION','REINGRESO') NOT NULL,
  ADD COLUMN return_id INT UNSIGNED NULL AFTER sale_id,
  ADD KEY ix_mov_return (return_id),
  ADD CONSTRAINT fk_mov_return FOREIGN KEY (return_id) REFERENCES product_returns(id) ON DELETE RESTRICT;

INSERT IGNORE INTO permissions (codigo, modulo, descripcion) VALUES
  ('reingresos.crear',          'Transferencias', 'Reingresar mercadería de un punto de venta al depósito'),
  ('reingresos.ver',            'Transferencias', 'Consultar el historial de reingresos'),
  ('reingresos.motivos',        'Transferencias', 'Configurar los motivos de reingreso'),
  ('deposito.stock.consultar',  'Transferencias', 'Consultar disponibilidad del depósito al armar pedidos (solo lectura)');

INSERT IGNORE INTO role_permissions (role_id, permission_code)
SELECT r.id, p.codigo FROM roles r JOIN permissions p
 WHERE (p.codigo IN ('reingresos.crear', 'reingresos.ver', 'deposito.stock.consultar')
        AND r.nombre IN ('Administrador General', 'Supervisor', 'Encargado Depósito', 'Encargado Punto de Venta'))
    OR (p.codigo IN ('reingresos.ver', 'deposito.stock.consultar') AND r.nombre IN ('Repositor'))
    OR (p.codigo = 'reingresos.motivos' AND r.nombre IN ('Administrador General', 'Supervisor'));
