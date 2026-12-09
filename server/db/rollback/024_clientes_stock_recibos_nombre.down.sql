-- Rollback of 024 (idempotent). Restores the old complex name, drops the receipt note (its data is lost) and the index.
--   mysql -u root -p depositos_distribucion < db/rollback/024_clientes_stock_recibos_nombre.down.sql
UPDATE catalog_settings cs JOIN complexes c ON c.id = cs.complex_id SET cs.titulo = 'Gabriel Prieto'
 WHERE cs.titulo = 'MotoRepuestos Prieto' AND c.nombre = 'MotoRepuestos Prieto';
SET @viejo := (SELECT COUNT(*) FROM complexes WHERE nombre = 'Gabriel Prieto');
UPDATE complexes SET nombre = 'Gabriel Prieto' WHERE nombre = 'MotoRepuestos Prieto' AND @viejo = 0;
SET @c := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'payments' AND column_name = 'observaciones');
SET @sql := IF(@c > 0, 'ALTER TABLE payments DROP COLUMN observaciones', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
SET @c := (SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'users' AND index_name = 'ix_users_complex_rol');
SET @sql := IF(@c > 0, 'ALTER TABLE users DROP KEY ix_users_complex_rol', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
DELETE FROM schema_migrations WHERE nombre = '024_clientes_stock_recibos_nombre.sql';
