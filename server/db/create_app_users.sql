-- =====================================================================
-- Usuarios de base de datos con MÍNIMO PRIVILEGIO para producción.
-- PLANTILLA: revisar contraseñas/host y ejecutar manualmente como administrador de MySQL.
-- (El proyecto en desarrollo usa root; NO usar root en producción.)
-- =====================================================================

-- 1) Usuario de la APLICACIÓN (lo usa la API: DB_USER / DB_PASSWORD del .env)
--    Solo DML. No puede alterar el esquema, crear triggers ni borrarlos (la auditoría queda protegida).
CREATE USER IF NOT EXISTS 'nodo_app'@'localhost' IDENTIFIED BY 'CAMBIAR-por-una-clave-larga-aleatoria';
GRANT SELECT, INSERT, UPDATE, DELETE ON depositos_distribucion.* TO 'nodo_app'@'localhost';
-- (La inmutabilidad de audit_log la garantizan los triggers trg_audit_no_update / trg_audit_no_delete,
--  que este usuario no puede eliminar por no tener privilegio TRIGGER.)

-- 2) Usuario de MIGRACIONES (solo para `npm run db:migrate` durante un despliegue; no queda en el .env de la API)
CREATE USER IF NOT EXISTS 'nodo_migrator'@'localhost' IDENTIFIED BY 'CAMBIAR-otra-clave-distinta';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, DROP, REFERENCES, CREATE VIEW, TRIGGER,
      CREATE TEMPORARY TABLES ON depositos_distribucion.* TO 'nodo_migrator'@'localhost';
-- Nota: `db:migrate --reset` (DROP DATABASE) es solo para desarrollo; en producción nunca se usa.

FLUSH PRIVILEGES;
