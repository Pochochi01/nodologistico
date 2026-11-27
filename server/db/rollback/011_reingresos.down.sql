-- =====================================================================
-- Rollback of 011 · re-entries (idempotent).
--   mysql -u root -p depositos_distribucion < db/rollback/011_reingresos.down.sql
-- WARNING: it deletes the re-entry history. The stock already moved is NOT reverted (re-entries are
-- real physical movements). It refuses if movements of the new types exist, so the stock ledger is not
-- left inconsistent: in that case, keep the migration or export the history first.
-- Deploy the previous version of the code BEFORE running it.
-- =====================================================================

DROP PROCEDURE IF EXISTS rollback_011;
DELIMITER //
CREATE PROCEDURE rollback_011()
BEGIN
  IF (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'product_returns') > 0 THEN
    IF (SELECT COUNT(*) FROM stock_movements WHERE tipo IN ('DEVOLUCION', 'REINGRESO')) > 0 THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Hay movimientos de reingreso registrados: rollback cancelado para no romper el historial de stock';
    END IF;
    UPDATE transfers SET estado = 'RECIBIDO' WHERE estado IN ('PARCIALMENTE_DEVUELTO', 'DEVUELTO');
    ALTER TABLE stock_movements DROP FOREIGN KEY fk_mov_return, DROP INDEX ix_mov_return, DROP COLUMN return_id,
      MODIFY tipo ENUM('INGRESO','EGRESO','TRANSFERENCIA','AJUSTE') NOT NULL;
    DROP TABLE product_return_items;
    DROP TABLE product_returns;
    DROP TABLE return_reasons;
    ALTER TABLE transfer_items DROP CHECK ck_ti_devuelta, DROP COLUMN cantidad_devuelta;
    ALTER TABLE transfers MODIFY estado ENUM('BORRADOR','PENDIENTE','APROBADO','EN_PREPARACION','DESPACHADO','RECIBIDO','CERRADO','CANCELADO') NOT NULL;
    DELETE FROM role_permissions WHERE permission_code IN ('reingresos.crear','reingresos.ver','reingresos.motivos','deposito.stock.consultar');
    DELETE FROM permissions WHERE codigo IN ('reingresos.crear','reingresos.ver','reingresos.motivos','deposito.stock.consultar');
  END IF;
  DELETE FROM schema_migrations WHERE nombre = '011_reingresos.sql';
END//
DELIMITER ;
CALL rollback_011();
DROP PROCEDURE rollback_011;
