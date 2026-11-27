-- Rollback of 013 (idempotent). The customer of the orders is lost (registered and manual); the orders are kept.
--   mysql -u root -p depositos_distribucion < db/rollback/013_cliente_en_pedidos_pv.down.sql
SET @c := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'transfers' AND column_name = 'customer_id');
SET @sql := IF(@c > 0,
  'ALTER TABLE transfers DROP CHECK ck_tr_cliente_tipo, DROP CHECK ck_tr_cliente_manual, DROP CHECK ck_tr_cliente_unico,
     DROP FOREIGN KEY fk_tr_customer, DROP INDEX ix_transfer_customer,
     DROP COLUMN cliente_manual_observaciones, DROP COLUMN cliente_manual_documento, DROP COLUMN cliente_manual_telefono,
     DROP COLUMN cliente_manual_nombre, DROP COLUMN customer_id',
  'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
DELETE FROM schema_migrations WHERE nombre = '013_cliente_en_pedidos_pv.sql';
