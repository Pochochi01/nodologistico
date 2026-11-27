-- =====================================================================
-- 013 · Customer on point of sale orders (/pv/pedidos = transfers of type PEDIDO_PUNTO_VENTA).
--   Optional. Two mutually exclusive modes:
--     - registered: customer_id → customers (keeps the link with the customer).
--     - manual:     customer_id NULL + cliente_manual_* (exists only for that order; no customer is created).
--   Historical orders have no customer (all NULL) and keep working unchanged.
-- Rollback: db/rollback/013_cliente_en_pedidos_pv.down.sql
-- =====================================================================

ALTER TABLE transfers
  ADD COLUMN customer_id                  INT UNSIGNED NULL AFTER point_of_sale_id,
  ADD COLUMN cliente_manual_nombre        VARCHAR(160) NULL AFTER customer_id,
  ADD COLUMN cliente_manual_telefono      VARCHAR(40)  NULL AFTER cliente_manual_nombre,
  ADD COLUMN cliente_manual_documento     VARCHAR(20)  NULL AFTER cliente_manual_telefono,
  ADD COLUMN cliente_manual_observaciones VARCHAR(500) NULL AFTER cliente_manual_documento,
  ADD KEY ix_transfer_customer (customer_id),
  ADD CONSTRAINT fk_tr_customer FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE RESTRICT,
  -- registered OR manual, never both
  ADD CONSTRAINT ck_tr_cliente_unico CHECK (customer_id IS NULL OR cliente_manual_nombre IS NULL),
  -- the manual details require the name (no "half" customers)
  ADD CONSTRAINT ck_tr_cliente_manual CHECK (cliente_manual_nombre IS NOT NULL
      OR (cliente_manual_telefono IS NULL AND cliente_manual_documento IS NULL AND cliente_manual_observaciones IS NULL)),
  -- only PV orders carry a customer (the depot replenishments do not)
  ADD CONSTRAINT ck_tr_cliente_tipo CHECK (tipo_origen = 'PEDIDO_PUNTO_VENTA' OR (customer_id IS NULL AND cliente_manual_nombre IS NULL));
