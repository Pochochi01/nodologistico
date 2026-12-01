-- =====================================================================
-- 017 · Review of the ACTIVE (open) cash session ("arqueo parcial").
--   pos_controls.sesion_abierta: 1 = the review was registered while the session was open (partial count: it stays in
--   the history but never settles the session); 0 = final review of a closed session (or legacy review by period).
--   Stored explicitly instead of comparing fecha_revision with cerrada_at: both are TIMESTAMP with 1-second
--   resolution, so a count and a closing within the same second would be indistinguishable.
-- Existing rows: 0 (before 017 only closed sessions or periods could be reviewed). Idempotent.
-- Rollback: db/rollback/017_revision_caja_abierta.down.sql
-- =====================================================================
SET @c := (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'pos_controls' AND column_name = 'sesion_abierta');
SET @sql := IF(@c = 0, 'ALTER TABLE pos_controls ADD COLUMN sesion_abierta TINYINT(1) NOT NULL DEFAULT 0 AFTER cash_session_id', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
