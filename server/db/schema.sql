-- =====================================================================
-- Esquema MySQL normalizado (3FN) - Sistema Multi-tenant de Depósitos
-- Discriminador de tenant: complex_id
-- =====================================================================

CREATE TABLE IF NOT EXISTS complexes (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  nombre      VARCHAR(120) NOT NULL,
  ubicacion   VARCHAR(255) NOT NULL,
  activo      TINYINT(1)   NOT NULL DEFAULT 1,
  created_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_complex_nombre (nombre)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS users (
  id             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  complex_id     INT UNSIGNED NULL,
  nombre         VARCHAR(120) NOT NULL,
  email          VARCHAR(160) NOT NULL,
  password_hash  VARCHAR(255) NOT NULL,
  rol            ENUM('SUPER_ADMIN','ADMIN_COMPLEJO','OPERARIO','CLIENTE') NOT NULL,
  activo         TINYINT(1) NOT NULL DEFAULT 1,
  created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_users_email (email),
  KEY ix_users_complex (complex_id),
  CONSTRAINT fk_users_complex FOREIGN KEY (complex_id) REFERENCES complexes(id) ON DELETE RESTRICT,
  -- Solo el SUPER_ADMIN puede no pertenecer a un complejo
  CONSTRAINT ck_users_tenant CHECK ((rol = 'SUPER_ADMIN' AND complex_id IS NULL) OR (rol <> 'SUPER_ADMIN' AND complex_id IS NOT NULL))
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS sales_channels (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  complex_id  INT UNSIGNED NOT NULL,
  codigo      ENUM('MINORISTA','DRUGSTORE','SUPERMERCADO','MAYORISTA','HORECA') NOT NULL,
  nombre      VARCHAR(80) NOT NULL,
  UNIQUE KEY uq_channel_complex_codigo (complex_id, codigo),
  CONSTRAINT fk_channels_complex FOREIGN KEY (complex_id) REFERENCES complexes(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- Datos comerciales del cliente (1:1 con users rol CLIENTE). Canal asignado.
CREATE TABLE IF NOT EXISTS client_accounts (
  user_id           INT UNSIGNED PRIMARY KEY,
  sales_channel_id  INT UNSIGNED NOT NULL,
  razon_social      VARCHAR(160) NOT NULL,
  cuit              VARCHAR(20)  NOT NULL,
  direccion_entrega VARCHAR(255) NULL,
  CONSTRAINT fk_client_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_client_channel FOREIGN KEY (sales_channel_id) REFERENCES sales_channels(id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS providers (
  id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  complex_id    INT UNSIGNED NOT NULL,
  razon_social  VARCHAR(160) NOT NULL,
  cuit          VARCHAR(20)  NOT NULL,
  contacto      VARCHAR(160) NULL,
  UNIQUE KEY uq_provider_complex_cuit (complex_id, cuit),
  CONSTRAINT fk_providers_complex FOREIGN KEY (complex_id) REFERENCES complexes(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS products (
  id               INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  complex_id       INT UNSIGNED NOT NULL,
  sku              VARCHAR(40)  NOT NULL,
  nombre_producto  VARCHAR(160) NOT NULL,
  costo_base       DECIMAL(12,2) NOT NULL CHECK (costo_base >= 0),
  unidad_medida    VARCHAR(20)  NOT NULL DEFAULT 'UN',
  activo           TINYINT(1)   NOT NULL DEFAULT 1,
  UNIQUE KEY uq_product_complex_sku (complex_id, sku),
  CONSTRAINT fk_products_complex FOREIGN KEY (complex_id) REFERENCES complexes(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- Recepción (inbound) de mercadería de un proveedor
CREATE TABLE IF NOT EXISTS receptions (
  id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  complex_id    INT UNSIGNED NOT NULL,
  provider_id   INT UNSIGNED NOT NULL,
  remito        VARCHAR(40)  NOT NULL,
  recibido_por  INT UNSIGNED NOT NULL,
  fecha         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_reception_provider_remito (provider_id, remito),
  CONSTRAINT fk_reception_complex FOREIGN KEY (complex_id) REFERENCES complexes(id) ON DELETE CASCADE,
  CONSTRAINT fk_reception_provider FOREIGN KEY (provider_id) REFERENCES providers(id) ON DELETE RESTRICT,
  CONSTRAINT fk_reception_user FOREIGN KEY (recibido_por) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS inventory_batches (
  id                 INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  product_id         INT UNSIGNED NOT NULL,
  reception_id       INT UNSIGNED NULL,
  numero_lote        VARCHAR(40) NOT NULL,
  fecha_vencimiento  DATE NULL,
  stock_fisico       INT NOT NULL DEFAULT 0 CHECK (stock_fisico >= 0),
  ubicacion_rack     VARCHAR(30) NOT NULL,
  created_at         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_batch_product_lote (product_id, numero_lote),
  KEY ix_batch_fefo (product_id, fecha_vencimiento, created_at),
  CONSTRAINT fk_batch_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE RESTRICT,
  CONSTRAINT fk_batch_reception FOREIGN KEY (reception_id) REFERENCES receptions(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS price_lists (
  id                     INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  complex_id             INT UNSIGNED NOT NULL,
  nombre                 VARCHAR(120) NOT NULL,
  es_base                TINYINT(1) NOT NULL DEFAULT 0,
  fecha_vigencia_inicio  DATE NOT NULL,
  fecha_vigencia_fin     DATE NULL,
  UNIQUE KEY uq_pricelist_complex_nombre (complex_id, nombre),
  CONSTRAINT fk_pricelist_complex FOREIGN KEY (complex_id) REFERENCES complexes(id) ON DELETE CASCADE,
  CONSTRAINT ck_pricelist_fechas CHECK (fecha_vigencia_fin IS NULL OR fecha_vigencia_fin >= fecha_vigencia_inicio)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS channel_price_lists (
  canal_id       INT UNSIGNED NOT NULL,
  price_list_id  INT UNSIGNED NOT NULL,
  PRIMARY KEY (canal_id, price_list_id),
  CONSTRAINT fk_cpl_channel FOREIGN KEY (canal_id) REFERENCES sales_channels(id) ON DELETE CASCADE,
  CONSTRAINT fk_cpl_pricelist FOREIGN KEY (price_list_id) REFERENCES price_lists(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS product_prices (
  id               INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  price_list_id    INT UNSIGNED NOT NULL,
  product_id       INT UNSIGNED NOT NULL,
  precio           DECIMAL(12,2) NOT NULL CHECK (precio >= 0),
  margen_aplicado  DECIMAL(6,2)  NULL,
  UNIQUE KEY uq_price_list_product (price_list_id, product_id),
  CONSTRAINT fk_pp_pricelist FOREIGN KEY (price_list_id) REFERENCES price_lists(id) ON DELETE CASCADE,
  CONSTRAINT fk_pp_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS volume_discounts (
  id                INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  sales_channel_id  INT UNSIGNED NOT NULL,
  product_id        INT UNSIGNED NOT NULL,
  cantidad_minima   INT NOT NULL CHECK (cantidad_minima > 0),
  tipo_descuento    ENUM('PORCENTAJE','MONTO_FIJO') NOT NULL,
  valor_descuento   DECIMAL(12,2) NOT NULL CHECK (valor_descuento >= 0),
  UNIQUE KEY uq_vd (sales_channel_id, product_id, cantidad_minima),
  CONSTRAINT fk_vd_channel FOREIGN KEY (sales_channel_id) REFERENCES sales_channels(id) ON DELETE CASCADE,
  CONSTRAINT fk_vd_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS orders (
  id                INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  complex_id        INT UNSIGNED NOT NULL,
  cliente_id        INT UNSIGNED NOT NULL,
  sales_channel_id  INT UNSIGNED NOT NULL,
  estado            ENUM('PENDIENTE','APROBADO','EN_PICKING','EXPEDIDO') NOT NULL DEFAULT 'PENDIENTE',
  total             DECIMAL(14,2) NOT NULL DEFAULT 0,
  created_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY ix_orders_complex_estado (complex_id, estado),
  CONSTRAINT fk_orders_complex FOREIGN KEY (complex_id) REFERENCES complexes(id) ON DELETE CASCADE,
  CONSTRAINT fk_orders_cliente FOREIGN KEY (cliente_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_orders_channel FOREIGN KEY (sales_channel_id) REFERENCES sales_channels(id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS order_items (
  id                   INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  order_id             INT UNSIGNED NOT NULL,
  product_id           INT UNSIGNED NOT NULL,
  cantidad_solicitada  INT NOT NULL CHECK (cantidad_solicitada > 0),
  precio_unitario      DECIMAL(12,2) NOT NULL,
  subtotal             DECIMAL(14,2) NOT NULL,
  UNIQUE KEY uq_order_product (order_id, product_id),
  CONSTRAINT fk_oi_order FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
  CONSTRAINT fk_oi_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE RESTRICT
) ENGINE=InnoDB;

-- Asignación de lotes a cada línea de pedido al iniciar picking (FEFO/FIFO)
CREATE TABLE IF NOT EXISTS order_item_allocations (
  id             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  order_item_id  INT UNSIGNED NOT NULL,
  batch_id       INT UNSIGNED NOT NULL,
  cantidad       INT NOT NULL CHECK (cantidad > 0),
  pickeado       TINYINT(1) NOT NULL DEFAULT 0,
  UNIQUE KEY uq_alloc (order_item_id, batch_id),
  CONSTRAINT fk_alloc_item FOREIGN KEY (order_item_id) REFERENCES order_items(id) ON DELETE CASCADE,
  CONSTRAINT fk_alloc_batch FOREIGN KEY (batch_id) REFERENCES inventory_batches(id) ON DELETE RESTRICT
) ENGINE=InnoDB;
