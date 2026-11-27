-- =====================================================================
-- 001 · Abastecimiento bidireccional Depósito ⇄ Puntos de Venta
-- Compatible con bases existentes: solo agrega tablas/columnas y
-- genera saldos iniciales en stock_movements para el stock histórico.
-- =====================================================================

-- Puntos de venta propios del complejo (destino de transferencias)
CREATE TABLE points_of_sale (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  complex_id  INT UNSIGNED NOT NULL,
  codigo      VARCHAR(20)  NOT NULL,
  nombre      VARCHAR(120) NOT NULL,
  direccion   VARCHAR(255) NULL,
  activo      TINYINT(1)   NOT NULL DEFAULT 1,
  created_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_pos_complex_codigo (complex_id, codigo),
  CONSTRAINT fk_pos_complex FOREIGN KEY (complex_id) REFERENCES complexes(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- Nuevo rol PUNTO_VENTA, vinculado a un punto de venta
ALTER TABLE users
  MODIFY rol ENUM('SUPER_ADMIN','ADMIN_COMPLEJO','OPERARIO','CLIENTE','PUNTO_VENTA') NOT NULL,
  ADD COLUMN point_of_sale_id INT UNSIGNED NULL AFTER complex_id,
  ADD KEY ix_users_pos (point_of_sale_id),
  ADD CONSTRAINT fk_users_pos FOREIGN KEY (point_of_sale_id) REFERENCES points_of_sale(id),
  ADD CONSTRAINT ck_users_pos CHECK ((rol = 'PUNTO_VENTA') = (point_of_sale_id IS NOT NULL));

-- Stock por punto de venta y producto (+ parámetros opcionales de reposición)
CREATE TABLE pos_stock (
  point_of_sale_id  INT UNSIGNED NOT NULL,
  product_id        INT UNSIGNED NOT NULL,
  stock_actual      INT NOT NULL DEFAULT 0,
  stock_minimo      INT NULL,
  stock_optimo      INT NULL,
  updated_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (point_of_sale_id, product_id),
  KEY ix_pos_stock_product (product_id),
  CONSTRAINT fk_pstock_pos FOREIGN KEY (point_of_sale_id) REFERENCES points_of_sale(id) ON DELETE CASCADE,
  CONSTRAINT fk_pstock_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
  CONSTRAINT ck_pstock_actual CHECK (stock_actual >= 0),
  CONSTRAINT ck_pstock_niveles CHECK (
    (stock_minimo IS NULL OR stock_minimo >= 0)
    AND (stock_optimo IS NULL OR stock_optimo >= 0)
    AND (stock_minimo IS NULL OR stock_optimo IS NULL OR stock_optimo >= stock_minimo))
) ENGINE=InnoDB;

-- Entidad unificada: pedidos de PV y reposiciones del depósito
CREATE TABLE transfers (
  id                 INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  complex_id         INT UNSIGNED NOT NULL COMMENT 'Depósito origen (deposito_id)',
  numero             VARCHAR(20)  NOT NULL,
  tipo_origen        ENUM('PEDIDO_PUNTO_VENTA','REPOSICION_DEPOSITO') NOT NULL,
  point_of_sale_id   INT UNSIGNED NOT NULL COMMENT 'Destino (punto_venta_id)',
  estado             ENUM('BORRADOR','PENDIENTE','APROBADO','EN_PREPARACION','DESPACHADO','RECIBIDO','CERRADO','CANCELADO') NOT NULL,
  fecha_solicitud    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  fecha_aprobacion   TIMESTAMP NULL,
  fecha_despacho     TIMESTAMP NULL,
  fecha_recepcion    TIMESTAMP NULL,
  usuario_creador    INT UNSIGNED NOT NULL,
  usuario_aprobador  INT UNSIGNED NULL,
  observaciones      VARCHAR(1000) NULL,
  updated_at         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_transfer_numero (complex_id, numero),
  KEY ix_transfer_estado (complex_id, estado),
  KEY ix_transfer_pos (point_of_sale_id, estado),
  CONSTRAINT fk_tr_complex FOREIGN KEY (complex_id) REFERENCES complexes(id) ON DELETE CASCADE,
  CONSTRAINT fk_tr_pos FOREIGN KEY (point_of_sale_id) REFERENCES points_of_sale(id) ON DELETE RESTRICT,
  CONSTRAINT fk_tr_creador FOREIGN KEY (usuario_creador) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_tr_aprobador FOREIGN KEY (usuario_aprobador) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE transfer_items (
  id                   INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  transfer_id          INT UNSIGNED NOT NULL,
  product_id           INT UNSIGNED NOT NULL,
  cantidad_solicitada  INT NOT NULL,
  cantidad_aprobada    INT NULL,
  cantidad_despachada  INT NULL,
  cantidad_recibida    INT NULL,
  UNIQUE KEY uq_transfer_product (transfer_id, product_id),
  CONSTRAINT fk_ti_transfer FOREIGN KEY (transfer_id) REFERENCES transfers(id) ON DELETE CASCADE,
  CONSTRAINT fk_ti_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE RESTRICT,
  CONSTRAINT ck_ti_cantidades CHECK (
    cantidad_solicitada > 0
    AND (cantidad_aprobada IS NULL OR cantidad_aprobada BETWEEN 0 AND cantidad_solicitada)
    AND (cantidad_despachada IS NULL OR cantidad_despachada BETWEEN 0 AND COALESCE(cantidad_aprobada, cantidad_solicitada))
    AND (cantidad_recibida IS NULL OR cantidad_recibida BETWEEN 0 AND COALESCE(cantidad_despachada, 0)))
) ENGINE=InnoDB;

-- Libro mayor de stock: toda variación de stock (depósito o PV) genera una fila.
-- cantidad con signo: + entra a la ubicación, − sale. Ubicación = depósito si point_of_sale_id IS NULL.
CREATE TABLE stock_movements (
  id                INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  complex_id        INT UNSIGNED NOT NULL,
  tipo              ENUM('INGRESO','EGRESO','TRANSFERENCIA','AJUSTE') NOT NULL,
  product_id        INT UNSIGNED NOT NULL,
  point_of_sale_id  INT UNSIGNED NULL,
  batch_id          INT UNSIGNED NULL,
  cantidad          INT NOT NULL,
  reception_id      INT UNSIGNED NULL,
  order_id          INT UNSIGNED NULL,
  transfer_id       INT UNSIGNED NULL,
  user_id           INT UNSIGNED NULL,
  observacion       VARCHAR(255) NULL,
  created_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_mov_complex_fecha (complex_id, created_at),
  KEY ix_mov_product (product_id, created_at),
  KEY ix_mov_pos (point_of_sale_id, created_at),
  CONSTRAINT fk_mov_complex FOREIGN KEY (complex_id) REFERENCES complexes(id) ON DELETE CASCADE,
  CONSTRAINT fk_mov_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE RESTRICT,
  CONSTRAINT fk_mov_pos FOREIGN KEY (point_of_sale_id) REFERENCES points_of_sale(id) ON DELETE RESTRICT,
  CONSTRAINT fk_mov_batch FOREIGN KEY (batch_id) REFERENCES inventory_batches(id) ON DELETE RESTRICT,
  CONSTRAINT fk_mov_reception FOREIGN KEY (reception_id) REFERENCES receptions(id) ON DELETE RESTRICT,
  CONSTRAINT fk_mov_order FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE RESTRICT,
  CONSTRAINT fk_mov_transfer FOREIGN KEY (transfer_id) REFERENCES transfers(id) ON DELETE RESTRICT,
  CONSTRAINT fk_mov_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT ck_mov_cantidad CHECK (cantidad <> 0)
) ENGINE=InnoDB;

-- Auditoría genérica (transferencias, pedidos, ajustes, niveles de stock…)
CREATE TABLE audit_log (
  id               BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  complex_id       INT UNSIGNED NULL,
  user_id          INT UNSIGNED NULL,
  entidad          VARCHAR(40) NOT NULL,
  entidad_id       INT UNSIGNED NOT NULL,
  accion           VARCHAR(40) NOT NULL,
  estado_anterior  VARCHAR(30) NULL,
  estado_nuevo     VARCHAR(30) NULL,
  ip               VARCHAR(45) NULL,
  detalle          JSON NULL,
  created_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_audit_entidad (entidad, entidad_id),
  KEY ix_audit_complex_fecha (complex_id, created_at),
  CONSTRAINT fk_audit_complex FOREIGN KEY (complex_id) REFERENCES complexes(id) ON DELETE CASCADE,
  CONSTRAINT fk_audit_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- Compatibilidad histórica: el stock existente queda respaldado por un movimiento de saldo inicial,
-- de modo que SUM(stock_movements) por lote = stock_fisico desde el primer día.
INSERT INTO stock_movements (complex_id, tipo, product_id, batch_id, cantidad, reception_id, observacion)
SELECT p.complex_id, 'AJUSTE', b.product_id, b.id, b.stock_fisico, b.reception_id, 'Saldo inicial (migración 001)'
  FROM inventory_batches b JOIN products p ON p.id = b.product_id
 WHERE b.stock_fisico > 0;
