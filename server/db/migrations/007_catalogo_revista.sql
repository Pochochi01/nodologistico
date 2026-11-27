-- =====================================================================
-- 007 · F4: catálogo digital, pedidos desde catálogo y revista.
-- =====================================================================

CREATE TABLE categories (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  complex_id  INT UNSIGNED NOT NULL,
  nombre      VARCHAR(80)  NOT NULL,
  slug        VARCHAR(90)  NOT NULL,
  orden       SMALLINT NOT NULL DEFAULT 0,
  activo      TINYINT(1) NOT NULL DEFAULT 1,
  deleted_at  TIMESTAMP NULL,
  UNIQUE KEY uq_category_slug (complex_id, slug),
  CONSTRAINT fk_category_complex FOREIGN KEY (complex_id) REFERENCES complexes(id) ON DELETE CASCADE
) ENGINE=InnoDB;

ALTER TABLE products
  ADD COLUMN descripcion VARCHAR(500) NULL AFTER nombre_producto,
  ADD COLUMN category_id INT UNSIGNED NULL AFTER descripcion,
  ADD COLUMN destacado TINYINT(1) NOT NULL DEFAULT 0 AFTER category_id,
  ADD KEY ix_products_category (category_id),
  ADD CONSTRAINT fk_products_category FOREIGN KEY (category_id) REFERENCES categories(id);

-- Imágenes re-codificadas por el servidor; `archivo` es la base del nombre (variantes .webp, _t.webp, .jpg)
CREATE TABLE product_images (
  id           INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  product_id   INT UNSIGNED NOT NULL,
  archivo      VARCHAR(80)  NOT NULL,
  orden        SMALLINT NOT NULL DEFAULT 0,
  es_principal TINYINT(1) NOT NULL DEFAULT 0,
  deleted_at   TIMESTAMP NULL,
  created_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  -- Una sola principal activa por producto
  principal_key INT UNSIGNED AS (IF(es_principal = 1 AND deleted_at IS NULL, product_id, NULL)) STORED,
  UNIQUE KEY uq_image_principal (principal_key),
  KEY ix_images_product (product_id, orden),
  CONSTRAINT fk_image_product FOREIGN KEY (product_id) REFERENCES products(id)
) ENGINE=InnoDB;

-- Configuración del catálogo (1:1 con el complejo)
CREATE TABLE catalog_settings (
  complex_id        INT UNSIGNED PRIMARY KEY,
  publico           TINYINT(1) NOT NULL DEFAULT 0 COMMENT 'Catálogo visible sin login en /c/<slug>',
  slug              VARCHAR(60) NOT NULL,
  titulo            VARCHAR(120) NOT NULL,
  subtitulo         VARCHAR(255) NULL,
  sales_channel_id  INT UNSIGNED NULL COMMENT 'Canal cuyos precios se publican (NULL = MINORISTA)',
  mostrar_precios   TINYINT(1) NOT NULL DEFAULT 1,
  mostrar_stock     TINYINT(1) NOT NULL DEFAULT 0,
  whatsapp          VARCHAR(20) NULL COMMENT 'Solo dígitos con código de país',
  email_pedidos     VARCHAR(160) NULL,
  logo_archivo      VARCHAR(80) NULL,
  updated_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_catalog_slug (slug),
  CONSTRAINT fk_cs_complex FOREIGN KEY (complex_id) REFERENCES complexes(id) ON DELETE CASCADE,
  CONSTRAINT fk_cs_channel FOREIGN KEY (sales_channel_id) REFERENCES sales_channels(id),
  CONSTRAINT ck_cs_slug CHECK (slug REGEXP '^[a-z0-9]+(-[a-z0-9]+)*$')
) ENGINE=InnoDB;

CREATE TABLE catalog_banners (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  complex_id  INT UNSIGNED NOT NULL,
  archivo     VARCHAR(80)  NOT NULL,
  titulo      VARCHAR(120) NULL,
  orden       SMALLINT NOT NULL DEFAULT 0,
  activo      TINYINT(1) NOT NULL DEFAULT 1,
  deleted_at  TIMESTAMP NULL,
  CONSTRAINT fk_banner_complex FOREIGN KEY (complex_id) REFERENCES complexes(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- Historial de pedidos enviados desde el catálogo
CREATE TABLE catalog_requests (
  id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  complex_id      INT UNSIGNED NOT NULL,
  canal           ENUM('WHATSAPP','EMAIL','FORMULARIO','INTERNO') NOT NULL,
  nombre          VARCHAR(160) NOT NULL,
  telefono        VARCHAR(40)  NULL,
  email           VARCHAR(160) NULL,
  mensaje         VARCHAR(1000) NULL,
  total_estimado  DECIMAL(14,2) NULL,
  estado          ENUM('NUEVO','CONTACTADO','CONVERTIDO','DESCARTADO') NOT NULL DEFAULT 'NUEVO',
  email_enviado   TINYINT(1) NOT NULL DEFAULT 0,
  order_id        INT UNSIGNED NULL,
  user_id         INT UNSIGNED NULL,
  ip              VARCHAR(45) NULL,
  created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_creq_complex (complex_id, estado, created_at),
  CONSTRAINT fk_creq_complex FOREIGN KEY (complex_id) REFERENCES complexes(id) ON DELETE CASCADE,
  CONSTRAINT fk_creq_order FOREIGN KEY (order_id) REFERENCES orders(id),
  CONSTRAINT fk_creq_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT ck_creq_contacto CHECK (canal = 'INTERNO' OR telefono IS NOT NULL OR email IS NOT NULL)
) ENGINE=InnoDB;

CREATE TABLE catalog_request_items (
  request_id       INT UNSIGNED NOT NULL,
  product_id       INT UNSIGNED NOT NULL,
  cantidad         INT NOT NULL,
  precio_unitario  DECIMAL(12,2) NULL,
  PRIMARY KEY (request_id, product_id),
  CONSTRAINT fk_cri_request FOREIGN KEY (request_id) REFERENCES catalog_requests(id) ON DELETE CASCADE,
  CONSTRAINT fk_cri_product FOREIGN KEY (product_id) REFERENCES products(id),
  CONSTRAINT ck_cri_cantidad CHECK (cantidad > 0)
) ENGINE=InnoDB;

-- Configuración inicial (privada) para los complejos existentes: slug derivado del nombre
INSERT INTO catalog_settings (complex_id, slug, titulo)
SELECT id,
       CONCAT(TRIM(BOTH '-' FROM REGEXP_REPLACE(LOWER(CONVERT(nombre USING ascii)), '[^a-z0-9]+', '-')), '-', id),
       nombre
  FROM complexes;

INSERT INTO permissions (codigo, modulo, descripcion) VALUES
  ('catalogo.gestionar', 'Catálogo', 'Gestionar catálogo digital, imágenes, revista y pedidos recibidos');
INSERT IGNORE INTO role_permissions (role_id, permission_code)
SELECT r.id, 'catalogo.gestionar' FROM roles r WHERE r.nombre IN ('Administrador General', 'Supervisor');
