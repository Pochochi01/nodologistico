-- =====================================================================
-- 015 · Operational control and settlement (rendición) of points of sale.
--
-- Reuses the existing data as the source of truth (nothing is duplicated):
--   sales / sale_items        → sales, amounts, units, seller
--   cash_sessions / payments  → money reported at closing (efectivo_declarado) vs expected
--   pos_stock / stock_movements / transfers → current stock, entries, exits, orders
--   audit_log (immutable)     → every review is also audited
-- New, APPEND-ONLY (triggers block UPDATE and DELETE: reviews are never edited nor deleted;
-- a new resolution is a new row and the PV state is always the latest one):
--   pos_controls       one formal review of a PV for a period (snapshot of the figures + result)
--   pos_control_items  optional physical count per product (reported physical stock vs theoretical)
-- Permissions: rendiciones.ver (dashboard, detail, reports) and rendiciones.revisar (register reviews).
-- Idempotent. Rollback: db/rollback/015_control_rendiciones.down.sql
-- =====================================================================

CREATE TABLE IF NOT EXISTS pos_controls (
  id                     INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  complex_id             INT UNSIGNED NOT NULL,
  point_of_sale_id       INT UNSIGNED NOT NULL,
  user_id                INT UNSIGNED NOT NULL COMMENT 'Administrador responsable',
  fecha_revision         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT 'Fecha y hora del servidor (no editable)',
  periodo_desde          DATE NOT NULL,
  periodo_hasta          DATE NOT NULL,
  resultado              ENUM('APROBADO','OBSERVADO','RECHAZADO','PENDIENTE_REVISION') NOT NULL,
  coincide_venta_stock   TINYINT(1) NOT NULL DEFAULT 0,
  coincide_venta_dinero  TINYINT(1) NOT NULL DEFAULT 0,
  coincide_sobrante      TINYINT(1) NOT NULL DEFAULT 0,
  diferencias_detectadas TINYINT(1) NOT NULL DEFAULT 0,
  -- Snapshot of the period at the moment of the review (the source data can keep changing afterwards)
  ventas_cantidad        INT NOT NULL DEFAULT 0,
  ventas_total           DECIMAL(14,2) NOT NULL DEFAULT 0,
  unidades_vendidas      INT NOT NULL DEFAULT 0,
  recaudacion_esperada   DECIMAL(14,2) NOT NULL DEFAULT 0 COMMENT 'Efectivo esperado de las cajas cerradas del período',
  recaudacion_informada  DECIMAL(14,2) NOT NULL DEFAULT 0 COMMENT 'Efectivo rendido / declarado',
  diferencia_monto       DECIMAL(14,2) NOT NULL DEFAULT 0 COMMENT 'informada − esperada',
  stock_teorico          INT NOT NULL DEFAULT 0 COMMENT 'Productos contados: stock del sistema',
  stock_fisico           INT NULL COMMENT 'Productos contados: stock físico (NULL = sin conteo)',
  diferencia_stock       INT NOT NULL DEFAULT 0 COMMENT 'físico − teórico',
  observaciones          VARCHAR(2000) NULL,
  created_at             TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_ctrl_pos (point_of_sale_id, id),
  KEY ix_ctrl_complex_fecha (complex_id, fecha_revision),
  CONSTRAINT fk_ctrl_complex FOREIGN KEY (complex_id) REFERENCES complexes(id) ON DELETE CASCADE,
  CONSTRAINT fk_ctrl_pos FOREIGN KEY (point_of_sale_id) REFERENCES points_of_sale(id),
  CONSTRAINT fk_ctrl_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT ck_ctrl_periodo CHECK (periodo_hasta >= periodo_desde),
  CONSTRAINT ck_ctrl_montos CHECK (ventas_total >= 0 AND recaudacion_esperada >= 0 AND recaudacion_informada >= 0),
  -- Observed / rejected reviews must explain why
  CONSTRAINT ck_ctrl_obs CHECK (resultado IN ('APROBADO','PENDIENTE_REVISION') OR CHAR_LENGTH(TRIM(COALESCE(observaciones, ''))) > 0)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS pos_control_items (
  id             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  control_id     INT UNSIGNED NOT NULL,
  product_id     INT UNSIGNED NOT NULL,
  stock_teorico  INT NOT NULL,
  stock_fisico   INT NOT NULL,
  diferencia     INT AS (stock_fisico - stock_teorico) STORED,
  UNIQUE KEY uq_ctrl_item (control_id, product_id),
  CONSTRAINT fk_ctrli_control FOREIGN KEY (control_id) REFERENCES pos_controls(id),
  CONSTRAINT fk_ctrli_product FOREIGN KEY (product_id) REFERENCES products(id),
  CONSTRAINT ck_ctrli_fisico CHECK (stock_fisico >= 0)
) ENGINE=InnoDB;

-- Append-only at the database level (same guarantee as audit_log)
DROP TRIGGER IF EXISTS trg_ctrl_no_update;
DROP TRIGGER IF EXISTS trg_ctrl_no_delete;
DROP TRIGGER IF EXISTS trg_ctrli_no_update;
DROP TRIGGER IF EXISTS trg_ctrli_no_delete;
CREATE TRIGGER trg_ctrl_no_update BEFORE UPDATE ON pos_controls FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'pos_controls es inmutable: registre una nueva revisión';
CREATE TRIGGER trg_ctrl_no_delete BEFORE DELETE ON pos_controls FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'pos_controls es inmutable: no se permiten eliminaciones';
CREATE TRIGGER trg_ctrli_no_update BEFORE UPDATE ON pos_control_items FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'pos_control_items es inmutable';
CREATE TRIGGER trg_ctrli_no_delete BEFORE DELETE ON pos_control_items FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'pos_control_items es inmutable';

INSERT IGNORE INTO permissions (codigo, modulo, descripcion) VALUES
  ('rendiciones.ver',     'Control operativo', 'Ver el control operativo y las rendiciones de los puntos de venta'),
  ('rendiciones.revisar', 'Control operativo', 'Registrar revisiones: aprobar, observar o rechazar rendiciones');

-- Templates and every complex: the administrator reviews; the supervisor only views
INSERT IGNORE INTO role_permissions (role_id, permission_code)
SELECT r.id, p.codigo FROM roles r JOIN permissions p
 WHERE (r.nombre = 'Administrador General' AND p.codigo IN ('rendiciones.ver', 'rendiciones.revisar'))
    OR (r.nombre = 'Supervisor' AND p.codigo = 'rendiciones.ver');
