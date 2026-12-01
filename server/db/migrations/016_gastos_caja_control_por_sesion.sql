-- =====================================================================
-- 016 · Operating expenses per cash session + operational control per CASH SESSION.
--
--   cash_expenses (spec: "caja_gastos"): expenses paid from the drawer of an OPEN cash session.
--     Editable/deletable only while the session is open (triggers: the database rejects any change once closed).
--     They are discounted from the expected collection: single formula in server/src/services/cashSession.js.
--   cash_sessions.total_gastos: snapshot of the expenses at closing (0 for existing sessions: they had none).
--   pos_controls.cash_session_id / total_gastos: a review belongs to ONE closed cash session (unit of analysis).
--     Existing reviews (by period, before this version) keep cash_session_id NULL and are shown as "por período".
--   Permission gastos.gestionar (PV: Encargado, Cajero; admin roles).
--   Control operativo: every administrator (scope ADMIN_COMPLEJO / SUPER_ADMIN) may view and review;
--     rendiciones.ver / rendiciones.revisar are also granted to every role of scope TODOS for consistency.
-- Idempotent (IF NOT EXISTS / information_schema). No data is modified nor lost.
-- Rollback: db/rollback/016_gastos_caja_control_por_sesion.down.sql
-- =====================================================================

CREATE TABLE IF NOT EXISTS cash_expenses (
  id                 INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  complex_id         INT UNSIGNED NOT NULL,
  point_of_sale_id   INT UNSIGNED NOT NULL,
  cash_session_id    INT UNSIGNED NOT NULL,
  user_id            INT UNSIGNED NOT NULL COMMENT 'Usuario que registró el gasto',
  fecha              DATETIME NOT NULL COMMENT 'Fecha y hora del gasto (informada por el usuario)',
  concepto           VARCHAR(160) NOT NULL,
  observaciones      VARCHAR(500) NULL,
  monto              DECIMAL(14,2) NOT NULL,
  comprobante        VARCHAR(40) NULL COMMENT 'Base del archivo de imagen (services/media.js, prefijo c)',
  created_at         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY ix_exp_session (cash_session_id),
  KEY ix_exp_pos_fecha (point_of_sale_id, fecha),
  CONSTRAINT fk_exp_complex FOREIGN KEY (complex_id) REFERENCES complexes(id) ON DELETE CASCADE,
  CONSTRAINT fk_exp_pos FOREIGN KEY (point_of_sale_id) REFERENCES points_of_sale(id),
  CONSTRAINT fk_exp_session FOREIGN KEY (cash_session_id) REFERENCES cash_sessions(id),
  CONSTRAINT fk_exp_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT ck_exp_monto CHECK (monto > 0),
  CONSTRAINT ck_exp_concepto CHECK (CHAR_LENGTH(TRIM(concepto)) > 0)
) ENGINE=InnoDB;

-- Closed session = expenses locked (also enforced by the API)
DROP TRIGGER IF EXISTS trg_exp_open_ins;
DROP TRIGGER IF EXISTS trg_exp_open_upd;
DROP TRIGGER IF EXISTS trg_exp_open_del;
CREATE TRIGGER trg_exp_open_ins BEFORE INSERT ON cash_expenses FOR EACH ROW
  IF (SELECT cerrada_at FROM cash_sessions WHERE id = NEW.cash_session_id) IS NOT NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La caja está cerrada: no se pueden registrar gastos';
  END IF;
CREATE TRIGGER trg_exp_open_upd BEFORE UPDATE ON cash_expenses FOR EACH ROW
  IF (SELECT cerrada_at FROM cash_sessions WHERE id = OLD.cash_session_id) IS NOT NULL
     OR NEW.cash_session_id <> OLD.cash_session_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La caja está cerrada: el gasto ya forma parte de la rendición';
  END IF;
CREATE TRIGGER trg_exp_open_del BEFORE DELETE ON cash_expenses FOR EACH ROW
  IF (SELECT cerrada_at FROM cash_sessions WHERE id = OLD.cash_session_id) IS NOT NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La caja está cerrada: el gasto ya forma parte de la rendición';
  END IF;

-- cash_sessions.total_gastos (snapshot at closing)
SET @c := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'cash_sessions' AND column_name = 'total_gastos');
SET @sql := IF(@c = 0, 'ALTER TABLE cash_sessions ADD COLUMN total_gastos DECIMAL(14,2) NOT NULL DEFAULT 0 AFTER efectivo_declarado', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- pos_controls: review of ONE cash session (NULL = legacy review by period)
SET @c := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'pos_controls' AND column_name = 'cash_session_id');
SET @sql := IF(@c = 0,
  'ALTER TABLE pos_controls ADD COLUMN cash_session_id INT UNSIGNED NULL AFTER point_of_sale_id, ADD COLUMN total_gastos DECIMAL(14,2) NOT NULL DEFAULT 0 AFTER unidades_vendidas, ADD KEY ix_ctrl_session (cash_session_id, id), ADD CONSTRAINT fk_ctrl_session FOREIGN KEY (cash_session_id) REFERENCES cash_sessions(id)',
  'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- Index to list sessions by closing date (control operativo)
SET @i := (SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'cash_sessions' AND index_name = 'ix_session_cerrada');
SET @sql := IF(@i = 0, 'ALTER TABLE cash_sessions ADD KEY ix_session_cerrada (cerrada_at)', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

INSERT IGNORE INTO permissions (codigo, modulo, descripcion) VALUES
  ('gastos.gestionar', 'Ventas', 'Registrar, editar y eliminar gastos de la caja abierta');

INSERT IGNORE INTO role_permissions (role_id, permission_code)
SELECT r.id, 'gastos.gestionar' FROM roles r
 WHERE r.nombre IN ('Administrador General', 'Supervisor', 'Encargado Punto de Venta', 'Cajero');

-- Every administrator-scope role sees and reviews the operational control
INSERT IGNORE INTO role_permissions (role_id, permission_code)
SELECT r.id, p.codigo FROM roles r JOIN permissions p
 WHERE r.ambito = 'TODOS' AND p.codigo IN ('rendiciones.ver', 'rendiciones.revisar');

-- Expected / declared collection can be negative when the expenses exceed what was collected: relax the 015 check
SET @k := (SELECT COUNT(*) FROM information_schema.check_constraints WHERE constraint_schema = DATABASE() AND constraint_name = 'ck_ctrl_montos');
SET @sql := IF(@k > 0, 'ALTER TABLE pos_controls DROP CHECK ck_ctrl_montos', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
SET @k := (SELECT COUNT(*) FROM information_schema.check_constraints WHERE constraint_schema = DATABASE() AND constraint_name = 'ck_ctrl_ventas');
SET @sql := IF(@k = 0, 'ALTER TABLE pos_controls ADD CONSTRAINT ck_ctrl_ventas CHECK (ventas_total >= 0 AND total_gastos >= 0)', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
