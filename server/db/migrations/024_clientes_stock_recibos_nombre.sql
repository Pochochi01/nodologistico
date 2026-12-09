-- =====================================================================
-- 024 · Order customer lookup, payment receipts and the complex rename.
--   users ix_users_complex_rol (complex_id, rol, activo)   narrows the active wholesale customers of a complex
--                                                          before the text filter (GET /clients/lookup)
--   payments.observaciones                                 free note printed on the payment receipt (A4 / PDF)
--   Complex rename "Gabriel Prieto" → "MotoRepuestos Prieto" (complex name + catalog title only).
--     NOT renamed, on purpose: users.nombre (a PERSON called Gabriel Prieto, not the company), the public catalog
--     slug (shared links keep working) and audit_log / logs (append-only history).
--     Guarded: skipped if the new name already exists (complexes.nombre is UNIQUE).
-- Additive and idempotent. Rollback: db/rollback/024_clientes_stock_recibos_nombre.down.sql
-- =====================================================================
SET @c := (SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'users' AND index_name = 'ix_users_complex_rol');
SET @sql := IF(@c = 0, 'ALTER TABLE users ADD KEY ix_users_complex_rol (complex_id, rol, activo)', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

SET @c := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'payments' AND column_name = 'observaciones');
SET @sql := IF(@c = 0, 'ALTER TABLE payments ADD COLUMN observaciones VARCHAR(255) NULL', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

SET @nuevo := (SELECT COUNT(*) FROM complexes WHERE nombre = 'MotoRepuestos Prieto');
UPDATE complexes SET nombre = 'MotoRepuestos Prieto' WHERE nombre = 'Gabriel Prieto' AND @nuevo = 0;
UPDATE catalog_settings cs JOIN complexes c ON c.id = cs.complex_id
   SET cs.titulo = 'MotoRepuestos Prieto'
 WHERE cs.titulo = 'Gabriel Prieto' AND c.nombre = 'MotoRepuestos Prieto';
