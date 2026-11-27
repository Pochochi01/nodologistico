-- =====================================================================
-- 009 · Importación masiva de artículos por CSV (habilitada por complejo).
--   - complexes.importacion_articulos: la función solo existe para los complejos marcados (hoy: Gabriel Prieto).
--   - providers.cuit pasa a NULL para proveedores creados por importación (sin CUIT) + marca "pendiente".
--   - product_providers: relación N:M producto ⇄ proveedor.
--   - product_imports: historial de importaciones (además del registro en audit_log).
-- =====================================================================

ALTER TABLE complexes
  ADD COLUMN importacion_articulos TINYINT(1) NOT NULL DEFAULT 0 AFTER auth_code_minutos;

UPDATE complexes SET importacion_articulos = 1 WHERE nombre = 'Gabriel Prieto';

-- CUIT opcional solo para proveedores pendientes de completar. UNIQUE (complex_id, cuit) admite varios NULL.
-- Los proveedores existentes tienen CUIT y quedan con pendiente_datos = 0; el CHECK impide CUIT NULL sin la marca.
ALTER TABLE providers
  MODIFY cuit VARCHAR(20) NULL,
  ADD COLUMN pendiente_datos TINYINT(1) NOT NULL DEFAULT 0 AFTER contacto,
  ADD CONSTRAINT ck_providers_cuit_pendiente CHECK (cuit IS NOT NULL OR pendiente_datos = 1);

CREATE TABLE product_providers (
  id           INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  product_id   INT UNSIGNED NOT NULL,
  provider_id  INT UNSIGNED NOT NULL,
  created_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_product_provider (product_id, provider_id),
  KEY ix_pp_provider (provider_id),
  CONSTRAINT fk_prodprov_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
  CONSTRAINT fk_prodprov_provider FOREIGN KEY (provider_id) REFERENCES providers(id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE product_imports (
  id               INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  complex_id       INT UNSIGNED NOT NULL,
  user_id          INT UNSIGNED NOT NULL,
  archivo          VARCHAR(255) NOT NULL,
  sha256           CHAR(64)     NOT NULL,
  price_list_id    INT UNSIGNED NULL,
  filas            INT UNSIGNED NOT NULL,
  creados          INT UNSIGNED NOT NULL,
  actualizados     INT UNSIGNED NOT NULL,
  sin_cambios      INT UNSIGNED NOT NULL,
  errores          INT UNSIGNED NOT NULL,
  categorias_nuevas  INT UNSIGNED NOT NULL,
  proveedores_nuevos INT UNSIGNED NOT NULL,
  relaciones_nuevas  INT UNSIGNED NOT NULL,
  precios          INT UNSIGNED NOT NULL,
  created_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_import_complex (complex_id, created_at),
  CONSTRAINT fk_import_complex FOREIGN KEY (complex_id) REFERENCES complexes(id) ON DELETE CASCADE,
  CONSTRAINT fk_import_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_import_pricelist FOREIGN KEY (price_list_id) REFERENCES price_lists(id) ON DELETE SET NULL
) ENGINE=InnoDB;

INSERT INTO permissions (codigo, modulo, descripcion) VALUES
  ('productos.importar', 'Productos', 'Importar artículos, categorías, proveedores y precios desde CSV');
INSERT IGNORE INTO role_permissions (role_id, permission_code)
SELECT r.id, 'productos.importar' FROM roles r WHERE r.nombre IN ('Administrador General', 'Supervisor');
