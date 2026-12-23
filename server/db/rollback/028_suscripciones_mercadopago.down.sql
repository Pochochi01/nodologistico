-- Rollback of 028. WARNING: deletes the subscription history, payments and the Mercado Pago link.
-- Run it only on purpose (export the tables first in production). complexes / users are not touched.
--   mysql -u root -p depositos_distribucion < db/rollback/028_suscripciones_mercadopago.down.sql
DROP TABLE IF EXISTS mp_webhook_events;
DROP TABLE IF EXISTS mp_oauth_states;
DROP TABLE IF EXISTS mp_accounts;
DROP TABLE IF EXISTS subscription_payment_orders;
DROP TABLE IF EXISTS subscription_payments;
DROP TABLE IF EXISTS subscription_periods;
DROP TABLE IF EXISTS subscriptions;
DROP TABLE IF EXISTS platform_settings;
