BEGIN;
CREATE TABLE IF NOT EXISTS mercadopago_merchant_accounts (
 store_id VARCHAR(120) PRIMARY KEY,
 provider_user_id VARCHAR(80) NOT NULL,
 public_key TEXT NOT NULL,
 webhook_secret_ciphertext BYTEA NOT NULL,
 webhook_secret_iv BYTEA NOT NULL,
 webhook_secret_tag BYTEA NOT NULL,
 access_token_ciphertext BYTEA NOT NULL,
 access_token_iv BYTEA NOT NULL,
 access_token_tag BYTEA NOT NULL,
 refresh_token_ciphertext BYTEA,
 refresh_token_iv BYTEA,
 refresh_token_tag BYTEA,
 expires_at TIMESTAMPTZ,
 status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK(status IN ('active','error','disconnected')),
 last_error TEXT,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE mercadopago_merchant_accounts ALTER COLUMN refresh_token_ciphertext DROP NOT NULL;
ALTER TABLE mercadopago_merchant_accounts ALTER COLUMN refresh_token_iv DROP NOT NULL;
ALTER TABLE mercadopago_merchant_accounts ALTER COLUMN refresh_token_tag DROP NOT NULL;
ALTER TABLE mercadopago_merchant_accounts ALTER COLUMN expires_at DROP NOT NULL;
ALTER TABLE mercadopago_merchant_accounts ADD COLUMN IF NOT EXISTS public_key TEXT;
ALTER TABLE mercadopago_merchant_accounts ADD COLUMN IF NOT EXISTS webhook_secret_ciphertext BYTEA;
ALTER TABLE mercadopago_merchant_accounts ADD COLUMN IF NOT EXISTS webhook_secret_iv BYTEA;
ALTER TABLE mercadopago_merchant_accounts ADD COLUMN IF NOT EXISTS webhook_secret_tag BYTEA;
ALTER TABLE mercadopago_merchant_accounts DROP CONSTRAINT IF EXISTS mercadopago_merchant_accounts_provider_user_id_key;
CREATE TABLE IF NOT EXISTS mercadopago_webhook_events (
 event_key VARCHAR(160) PRIMARY KEY,
 payment_id VARCHAR(80) NOT NULL,
 payload JSONB NOT NULL DEFAULT '{}'::jsonb,
 received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mp_accounts_provider_user ON mercadopago_merchant_accounts(provider_user_id);
COMMIT;
