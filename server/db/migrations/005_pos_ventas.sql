-- =====================================================================
-- 005 · F3 POS: cajas, sesiones de caja, clientes de mostrador, ventas, pagos,
--       cuenta corriente y códigos de autorización administrativa.
-- =====================================================================

-- IVA por producto (los precios de lista son finales, IVA incluido; el IVA se discrimina en la venta)
ALTER TABLE products ADD COLUMN alicuota_iva DECIMAL(5,2) NOT NULL DEFAULT 21.00 AFTER costo_base,
  ADD CONSTRAINT ck_products_iva CHECK (alicuota_iva IN (0, 2.5, 5, 10.5, 21, 27));

-- Canal de precios del mostrador de cada PV (NULL = canal MINORISTA del complejo)
ALTER TABLE points_of_sale ADD COLUMN sales_channel_id INT UNSIGNED NULL AFTER direccion,
  ADD CONSTRAINT fk_pos_channel FOREIGN KEY (sales_channel_id) REFERENCES sales_channels(id);

-- Caja propia con numeración propia
CREATE TABLE cash_registers (
  id                INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  point_of_sale_id  INT UNSIGNED NOT NULL,
  codigo            VARCHAR(10)  NOT NULL,
  nombre            VARCHAR(60)  NOT NULL,
  ultimo_numero     INT UNSIGNED NOT NULL DEFAULT 0,
  activo            TINYINT(1) NOT NULL DEFAULT 1,
  created_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_register_pos_codigo (point_of_sale_id, codigo),
  CONSTRAINT fk_register_pos FOREIGN KEY (point_of_sale_id) REFERENCES points_of_sale(id)
) ENGINE=InnoDB;

-- Apertura / cierre de caja (arqueo). Una sola sesión abierta por caja.
CREATE TABLE cash_sessions (
  id                INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  register_id       INT UNSIGNED NOT NULL,
  abierta_por       INT UNSIGNED NOT NULL,
  abierta_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  monto_inicial     DECIMAL(14,2) NOT NULL DEFAULT 0,
  cerrada_por       INT UNSIGNED NULL,
  cerrada_at        TIMESTAMP NULL,
  efectivo_esperado DECIMAL(14,2) NULL,
  efectivo_declarado DECIMAL(14,2) NULL,
  abierta_key       INT UNSIGNED AS (IF(cerrada_at IS NULL, register_id, NULL)) STORED,
  UNIQUE KEY uq_session_abierta (abierta_key),
  KEY ix_session_register (register_id, abierta_at),
  CONSTRAINT fk_session_register FOREIGN KEY (register_id) REFERENCES cash_registers(id),
  CONSTRAINT fk_session_open_user FOREIGN KEY (abierta_por) REFERENCES users(id),
  CONSTRAINT fk_session_close_user FOREIGN KEY (cerrada_por) REFERENCES users(id),
  CONSTRAINT ck_session_montos CHECK (monto_inicial >= 0 AND (efectivo_declarado IS NULL OR efectivo_declarado >= 0))
) ENGINE=InnoDB;

-- Clientes de mostrador (REGISTRADO con datos completos / OCASIONAL solo nombre y teléfono)
CREATE TABLE customers (
  id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  complex_id      INT UNSIGNED NOT NULL,
  tipo            ENUM('REGISTRADO','OCASIONAL') NOT NULL DEFAULT 'REGISTRADO',
  nombre          VARCHAR(160) NOT NULL,
  dni             VARCHAR(20)  NULL,
  telefono        VARCHAR(40)  NULL,
  email           VARCHAR(160) NULL,
  direccion       VARCHAR(255) NULL,
  limite_credito  DECIMAL(14,2) NULL COMMENT 'NULL = sin cuenta corriente habilitada',
  user_id         INT UNSIGNED NULL COMMENT 'Vínculo opcional con un CLIENTE B2B',
  activo          TINYINT(1) NOT NULL DEFAULT 1,
  deleted_at      TIMESTAMP NULL,
  created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_customer_dni (complex_id, dni),
  KEY ix_customer_nombre (complex_id, nombre),
  KEY ix_customer_tel (complex_id, telefono),
  KEY ix_customer_email (complex_id, email),
  CONSTRAINT fk_customer_complex FOREIGN KEY (complex_id) REFERENCES complexes(id) ON DELETE CASCADE,
  CONSTRAINT fk_customer_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT ck_customer_registrado CHECK (tipo = 'OCASIONAL' OR dni IS NOT NULL),
  CONSTRAINT ck_customer_ocasional CHECK (tipo = 'REGISTRADO' OR (telefono IS NOT NULL AND limite_credito IS NULL)),
  CONSTRAINT ck_customer_limite CHECK (limite_credito IS NULL OR limite_credito >= 0)
) ENGINE=InnoDB;

CREATE TABLE sales (
  id                INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  complex_id        INT UNSIGNED NOT NULL,
  point_of_sale_id  INT UNSIGNED NOT NULL,
  register_id       INT UNSIGNED NOT NULL,
  session_id        INT UNSIGNED NOT NULL,
  numero_seq        INT UNSIGNED NOT NULL,
  numero            VARCHAR(30)  NOT NULL,
  customer_id       INT UNSIGNED NOT NULL,
  user_id           INT UNSIGNED NOT NULL,
  condicion         ENUM('CONTADO','PARCIAL','CUENTA_CORRIENTE') NOT NULL,
  subtotal          DECIMAL(14,2) NOT NULL COMMENT 'Neto sin IVA',
  impuestos         DECIMAL(14,2) NOT NULL,
  descuento         DECIMAL(14,2) NOT NULL DEFAULT 0 COMMENT 'Descuento global, IVA incluido',
  total             DECIMAL(14,2) NOT NULL,
  estado            ENUM('CERRADA','ANULADA_PARCIAL','ANULADA') NOT NULL DEFAULT 'CERRADA',
  observaciones     VARCHAR(255) NULL,
  created_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_sale_register_seq (register_id, numero_seq),
  KEY ix_sales_pos_fecha (point_of_sale_id, created_at),
  KEY ix_sales_customer (customer_id),
  CONSTRAINT fk_sale_complex FOREIGN KEY (complex_id) REFERENCES complexes(id) ON DELETE CASCADE,
  CONSTRAINT fk_sale_pos FOREIGN KEY (point_of_sale_id) REFERENCES points_of_sale(id),
  CONSTRAINT fk_sale_register FOREIGN KEY (register_id) REFERENCES cash_registers(id),
  CONSTRAINT fk_sale_session FOREIGN KEY (session_id) REFERENCES cash_sessions(id),
  CONSTRAINT fk_sale_customer FOREIGN KEY (customer_id) REFERENCES customers(id),
  CONSTRAINT fk_sale_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT ck_sale_montos CHECK (subtotal >= 0 AND impuestos >= 0 AND descuento >= 0 AND total >= 0)
) ENGINE=InnoDB;

CREATE TABLE sale_items (
  id               INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  sale_id          INT UNSIGNED NOT NULL,
  product_id       INT UNSIGNED NOT NULL,
  cantidad         INT NOT NULL,
  cantidad_anulada INT NOT NULL DEFAULT 0,
  precio_unitario  DECIMAL(12,2) NOT NULL COMMENT 'Final con IVA, tras descuento por volumen',
  alicuota_iva     DECIMAL(5,2)  NOT NULL,
  total            DECIMAL(14,2) NOT NULL COMMENT 'Antes del descuento global',
  UNIQUE KEY uq_sale_product (sale_id, product_id),
  CONSTRAINT fk_si_sale FOREIGN KEY (sale_id) REFERENCES sales(id),
  CONSTRAINT fk_si_product FOREIGN KEY (product_id) REFERENCES products(id),
  CONSTRAINT ck_si_cant CHECK (cantidad > 0 AND cantidad_anulada BETWEEN 0 AND cantidad)
) ENGINE=InnoDB;

-- Pagos y devoluciones (monto negativo = devolución). Todos pasan por una sesión de caja.
CREATE TABLE payments (
  id           INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  complex_id   INT UNSIGNED NOT NULL,
  session_id   INT UNSIGNED NOT NULL,
  customer_id  INT UNSIGNED NOT NULL,
  sale_id      INT UNSIGNED NULL,
  metodo       ENUM('EFECTIVO','TARJETA','TRANSFERENCIA','OTRO') NOT NULL,
  monto        DECIMAL(14,2) NOT NULL,
  concepto     ENUM('VENTA','COBRANZA','DEVOLUCION') NOT NULL,
  user_id      INT UNSIGNED NOT NULL,
  created_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_pay_session (session_id),
  CONSTRAINT fk_pay_complex FOREIGN KEY (complex_id) REFERENCES complexes(id) ON DELETE CASCADE,
  CONSTRAINT fk_pay_session FOREIGN KEY (session_id) REFERENCES cash_sessions(id),
  CONSTRAINT fk_pay_customer FOREIGN KEY (customer_id) REFERENCES customers(id),
  CONSTRAINT fk_pay_sale FOREIGN KEY (sale_id) REFERENCES sales(id),
  CONSTRAINT fk_pay_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT ck_pay_signo CHECK ((concepto = 'DEVOLUCION' AND monto < 0) OR (concepto <> 'DEVOLUCION' AND monto > 0))
) ENGINE=InnoDB;

-- Cuenta corriente: libro del cliente. saldo = Σ(debe − haber); positivo = el cliente debe.
CREATE TABLE customer_ledger (
  id           INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  customer_id  INT UNSIGNED NOT NULL,
  tipo         ENUM('VENTA','PAGO','NOTA_CREDITO','AJUSTE') NOT NULL,
  debe         DECIMAL(14,2) NOT NULL DEFAULT 0,
  haber        DECIMAL(14,2) NOT NULL DEFAULT 0,
  sale_id      INT UNSIGNED NULL,
  payment_id   INT UNSIGNED NULL,
  descripcion  VARCHAR(255) NOT NULL,
  user_id      INT UNSIGNED NOT NULL,
  created_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_ledger_customer (customer_id, id),
  CONSTRAINT fk_ledger_customer FOREIGN KEY (customer_id) REFERENCES customers(id),
  CONSTRAINT fk_ledger_sale FOREIGN KEY (sale_id) REFERENCES sales(id),
  CONSTRAINT fk_ledger_payment FOREIGN KEY (payment_id) REFERENCES payments(id),
  CONSTRAINT fk_ledger_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT ck_ledger_lado CHECK (debe >= 0 AND haber >= 0 AND (debe > 0) <> (haber > 0))
) ENGINE=InnoDB;

-- Códigos de autorización administrativa (se guarda solo el hash; un uso; vencimiento)
CREATE TABLE authorization_codes (
  id                INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  complex_id        INT UNSIGNED NOT NULL,
  codigo_hash       CHAR(64) NOT NULL,
  usuario_generador INT UNSIGNED NOT NULL,
  fecha_generacion  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  fecha_expiracion  TIMESTAMP NOT NULL,
  estado            ENUM('VIGENTE','USADO','EXPIRADO','REVOCADO') NOT NULL DEFAULT 'VIGENTE',
  motivo            VARCHAR(255) NULL,
  usado_por         INT UNSIGNED NULL,
  usado_at          TIMESTAMP NULL,
  sale_id           INT UNSIGNED NULL,
  UNIQUE KEY uq_code_hash (complex_id, codigo_hash),
  KEY ix_code_estado (complex_id, estado),
  CONSTRAINT fk_code_complex FOREIGN KEY (complex_id) REFERENCES complexes(id) ON DELETE CASCADE,
  CONSTRAINT fk_code_gen FOREIGN KEY (usuario_generador) REFERENCES users(id),
  CONSTRAINT fk_code_used FOREIGN KEY (usado_por) REFERENCES users(id),
  CONSTRAINT fk_code_sale FOREIGN KEY (sale_id) REFERENCES sales(id)
) ENGINE=InnoDB;

ALTER TABLE stock_movements
  ADD COLUMN sale_id INT UNSIGNED NULL AFTER task_id,
  ADD CONSTRAINT fk_mov_sale FOREIGN KEY (sale_id) REFERENCES sales(id);

-- Permiso de caja y asignación
INSERT INTO permissions (codigo, modulo, descripcion) VALUES
  ('caja.operar', 'Ventas', 'Abrir y cerrar caja'),
  ('ventas.ver',  'Ventas', 'Consultar ventas e historial de caja');
INSERT IGNORE INTO role_permissions (role_id, permission_code)
SELECT r.id, p.codigo FROM roles r JOIN permissions p
 WHERE p.codigo IN ('caja.operar','ventas.ver')
   AND r.nombre IN ('Administrador General','Supervisor','Encargado Punto de Venta','Cajero','Vendedor');
