-- =====================================================================
-- 028 · Subscriptions of the complexes (the tenant that pays NodoLogístico) + Mercado Pago collection.
--
-- Four states, never mixed in one field:
--   complexes.activo                     OPERATIVE/administrative state of the complex (existing; set by the platform
--                                        owner). The automatic process NEVER changes it.
--   subscriptions.estado                 ACTIVA | PENDIENTE_PAGO | VENCIDA (automatic, from the periods)
--                                        | SUSPENDIDA | CANCELADA (manual, by the platform owner)
--   subscription_payments.estado         state of EACH payment (APROBADO, PENDIENTE, RECHAZADO, DEVUELTO…)
--   mp_accounts.estado                   state of the Mercado Pago integration (CONECTADA, REVOCADA, ERROR)
-- Access of a complex = complexes.activo = 1 AND its subscription (if it has one) is not VENCIDA/SUSPENDIDA/CANCELADA.
-- A complex WITHOUT a subscription row keeps working exactly as before (no change for existing data).
--
-- Additive and idempotent (CREATE TABLE IF NOT EXISTS). Rollback: db/rollback/028_suscripciones_mercadopago.down.sql
-- =====================================================================

CREATE TABLE IF NOT EXISTS subscriptions (
  id               INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  complex_id       INT UNSIGNED NOT NULL,
  plan             VARCHAR(80)  NOT NULL DEFAULT 'Mensual',
  importe_mensual  DECIMAL(12,2) NOT NULL,
  moneda           CHAR(3)      NOT NULL DEFAULT 'ARS',
  fecha_inicio     DATE         NOT NULL,
  dia_vencimiento  TINYINT UNSIGNED NOT NULL DEFAULT 10,
  dias_gracia      TINYINT UNSIGNED NOT NULL DEFAULT 0,
  estado           ENUM('ACTIVA','PENDIENTE_PAGO','VENCIDA','SUSPENDIDA','CANCELADA') NOT NULL DEFAULT 'ACTIVA',
  observaciones    VARCHAR(1000) NULL,
  estado_desde     TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at       TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at       TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_subscription_complex (complex_id),
  KEY ix_subscription_estado (estado),
  CONSTRAINT fk_subscription_complex FOREIGN KEY (complex_id) REFERENCES complexes(id) ON DELETE RESTRICT,
  CONSTRAINT ck_subscription_dia CHECK (dia_vencimiento BETWEEN 1 AND 28),
  CONSTRAINT ck_subscription_importe CHECK (importe_mensual >= 0)
) ENGINE=InnoDB;

-- One row per billed month: the debt is never duplicated (UNIQUE subscription + period) and never deleted.
CREATE TABLE IF NOT EXISTS subscription_periods (
  id               INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  subscription_id  INT UNSIGNED NOT NULL,
  periodo          CHAR(7)      NOT NULL COMMENT 'YYYY-MM',
  importe          DECIMAL(12,2) NOT NULL,
  vencimiento      DATE         NOT NULL,
  pagado           DECIMAL(12,2) NOT NULL DEFAULT 0,
  estado           ENUM('PENDIENTE','PAGADO','BONIFICADO') NOT NULL DEFAULT 'PENDIENTE',
  created_at       TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at       TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_period (subscription_id, periodo),
  KEY ix_period_due (estado, vencimiento),
  CONSTRAINT fk_period_subscription FOREIGN KEY (subscription_id) REFERENCES subscriptions(id) ON DELETE RESTRICT
) ENGINE=InnoDB;

-- Every payment attempt and its state. Only APROBADO counts towards a period.
-- mp_payment_id UNIQUE = the same Mercado Pago payment can never be registered twice (idempotency).
CREATE TABLE IF NOT EXISTS subscription_payments (
  id               INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  subscription_id  INT UNSIGNED NOT NULL,
  period_id        INT UNSIGNED NULL,
  importe          DECIMAL(12,2) NOT NULL,
  moneda           CHAR(3)      NOT NULL DEFAULT 'ARS',
  fecha            DATETIME     NOT NULL,
  medio            ENUM('MERCADO_PAGO','TRANSFERENCIA','EFECTIVO','OTRO') NOT NULL,
  estado           ENUM('APROBADO','PENDIENTE','RECHAZADO','CANCELADO','DEVUELTO','CONTRACARGO','EN_MEDIACION') NOT NULL,
  referencia       VARCHAR(120) NULL,
  mp_payment_id    VARCHAR(40)  NULL,
  mp_status        VARCHAR(40)  NULL,
  mp_status_detail VARCHAR(80)  NULL,
  observaciones    VARCHAR(500) NULL,
  user_id          INT UNSIGNED NULL COMMENT 'who registered a manual payment (NULL = Mercado Pago)',
  created_at       TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at       TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_payment_mp (mp_payment_id),
  KEY ix_payment_sub (subscription_id, fecha),
  CONSTRAINT fk_payment_subscription FOREIGN KEY (subscription_id) REFERENCES subscriptions(id) ON DELETE RESTRICT,
  CONSTRAINT fk_payment_period FOREIGN KEY (period_id) REFERENCES subscription_periods(id) ON DELETE RESTRICT,
  CONSTRAINT fk_payment_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- Payment orders (Checkout Pro preferences) created for a period. external_reference identifies them in Mercado Pago.
CREATE TABLE IF NOT EXISTS subscription_payment_orders (
  id                 INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  subscription_id    INT UNSIGNED NOT NULL,
  period_id          INT UNSIGNED NOT NULL,
  external_reference VARCHAR(64)  NOT NULL,
  preference_id      VARCHAR(80)  NULL,
  init_point         VARCHAR(500) NULL,
  importe            DECIMAL(12,2) NOT NULL,
  created_by         INT UNSIGNED NULL,
  created_at         TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_order_ref (external_reference),
  KEY ix_order_period (period_id),
  CONSTRAINT fk_order_subscription FOREIGN KEY (subscription_id) REFERENCES subscriptions(id) ON DELETE RESTRICT,
  CONSTRAINT fk_order_period FOREIGN KEY (period_id) REFERENCES subscription_periods(id) ON DELETE RESTRICT
) ENGINE=InnoDB;

-- The platform owner's Mercado Pago account (receives the subscription payments). Tokens encrypted (AES-256-GCM).
CREATE TABLE IF NOT EXISTS mp_accounts (
  id                 TINYINT UNSIGNED PRIMARY KEY COMMENT 'always 1: one receiving account for the platform',
  mp_user_id         VARCHAR(40)  NOT NULL,
  access_token_enc   TEXT         NOT NULL,
  refresh_token_enc  TEXT         NULL,
  public_key         VARCHAR(120) NULL,
  scope              VARCHAR(120) NULL,
  live_mode          TINYINT(1)   NOT NULL DEFAULT 0,
  expires_at         DATETIME     NULL,
  estado             ENUM('CONECTADA','REVOCADA','ERROR') NOT NULL DEFAULT 'CONECTADA',
  ultimo_error       VARCHAR(300) NULL,
  linked_by          INT UNSIGNED NULL,
  linked_at          TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  refreshed_at       TIMESTAMP    NULL,
  CONSTRAINT ck_mp_single CHECK (id = 1),
  CONSTRAINT fk_mp_linked_by FOREIGN KEY (linked_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- OAuth "state" (CSRF) + PKCE verifier, single use, short-lived.
CREATE TABLE IF NOT EXISTS mp_oauth_states (
  state          CHAR(64)     PRIMARY KEY,
  user_id        INT UNSIGNED NOT NULL,
  code_verifier  VARCHAR(128) NOT NULL,
  expires_at     DATETIME     NOT NULL,
  CONSTRAINT fk_mp_state_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- Every notification received (dedup by topic + resource + action) and its reconciliation result.
CREATE TABLE IF NOT EXISTS mp_webhook_events (
  id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  dedup_key     VARCHAR(160) NOT NULL,
  topic         VARCHAR(40)  NULL,
  resource_id   VARCHAR(60)  NULL,
  firma_valida  TINYINT(1)   NULL COMMENT 'NULL = no secret configured',
  resultado     VARCHAR(40)  NULL,
  detalle       VARCHAR(500) NULL,
  received_at   TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  processed_at  TIMESTAMP    NULL,
  UNIQUE KEY uq_webhook_dedup (dedup_key)
) ENGINE=InnoDB;

-- Platform data shown to blocked customers ("Contactar al administrador"): configured, never invented.
CREATE TABLE IF NOT EXISTS platform_settings (
  id               TINYINT UNSIGNED PRIMARY KEY,
  contacto_nombre  VARCHAR(120) NULL,
  contacto_email   VARCHAR(160) NULL,
  contacto_whatsapp VARCHAR(30) NULL,
  updated_at       TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT ck_platform_single CHECK (id = 1)
) ENGINE=InnoDB;
INSERT IGNORE INTO platform_settings (id) VALUES (1);
