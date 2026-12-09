-- =====================================================================
-- 023 · Cash drawer: manual cash in/out movements + closing snapshot of every figure of the official formula.
--   saldo esperado = saldo inicial (monto_inicial) + ventas en efectivo + ingresos − gastos − retiros
--   cash_movements                 INGRESO / RETIRO of cash of an OPEN session (append-only, audited)
--   cash_sessions.total_ventas_efectivo / total_ingresos / total_retiros / diferencia_cierre
--                                  snapshot stored at closing (NULL while open). Existing closed sessions are
--                                  backfilled: they had no movements (0) and their difference is declared − expected.
-- monto_inicial keeps its name (= saldo_inicial); efectivo_esperado / efectivo_declarado already exist
-- (= saldo_esperado / saldo_contado). Additive and idempotent. Rollback: db/rollback/023_caja_movimientos_saldos.down.sql
-- =====================================================================
CREATE TABLE IF NOT EXISTS cash_movements (
  id               INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  cash_session_id  INT UNSIGNED NOT NULL,
  tipo             ENUM('INGRESO','RETIRO') NOT NULL,
  monto            DECIMAL(14,2) NOT NULL,
  motivo           VARCHAR(160) NOT NULL,
  user_id          INT UNSIGNED NOT NULL,
  created_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_cash_mov_session (cash_session_id, tipo),
  CONSTRAINT fk_cash_mov_session FOREIGN KEY (cash_session_id) REFERENCES cash_sessions(id),
  CONSTRAINT fk_cash_mov_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT ck_cash_mov_monto CHECK (monto > 0)
) ENGINE=InnoDB;

SET @c := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'cash_sessions' AND column_name = 'total_ventas_efectivo');
SET @sql := IF(@c = 0, 'ALTER TABLE cash_sessions ADD COLUMN total_ventas_efectivo DECIMAL(14,2) NULL, ADD COLUMN total_ingresos DECIMAL(14,2) NULL, ADD COLUMN total_retiros DECIMAL(14,2) NULL, ADD COLUMN diferencia_cierre DECIMAL(14,2) NULL', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

UPDATE cash_sessions cs
   SET cs.total_ingresos = 0, cs.total_retiros = 0,
       cs.total_ventas_efectivo = (SELECT COALESCE(SUM(p.monto), 0) FROM payments p WHERE p.session_id = cs.id AND p.metodo = 'EFECTIVO'),
       cs.diferencia_cierre = cs.efectivo_declarado - cs.efectivo_esperado
 WHERE cs.cerrada_at IS NOT NULL AND cs.efectivo_declarado IS NOT NULL AND cs.diferencia_cierre IS NULL;
