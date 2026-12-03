BEGIN;
CREATE TABLE IF NOT EXISTS mercadopago_merchant_accounts (
 store_id VARCHAR(120) PRIMARY KEY,
 provider_user_id VARCHAR(80) NOT NULL UNIQUE,
 public_key TEXT,
 access_token_ciphertext BYTEA NOT NULL, access_token_iv BYTEA NOT NULL, access_token_tag BYTEA NOT NULL,
 refresh_token_ciphertext BYTEA NOT NULL, refresh_token_iv BYTEA NOT NULL, refresh_token_tag BYTEA NOT NULL,
 expires_at TIMESTAMPTZ NOT NULL,
 status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK(status IN ('active','error','disconnected')),
 last_error TEXT,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS mercadopago_oauth_states (
 state_hash CHAR(64) PRIMARY KEY,
 store_id VARCHAR(120) NOT NULL,
 expires_at TIMESTAMPTZ NOT NULL,
 code_verifier_ciphertext BYTEA,
 code_verifier_iv BYTEA,
 code_verifier_tag BYTEA,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE mercadopago_oauth_states ADD COLUMN IF NOT EXISTS code_verifier_ciphertext BYTEA;
ALTER TABLE mercadopago_oauth_states ADD COLUMN IF NOT EXISTS code_verifier_iv BYTEA;
ALTER TABLE mercadopago_oauth_states ADD COLUMN IF NOT EXISTS code_verifier_tag BYTEA;
CREATE INDEX IF NOT EXISTS idx_mercadopago_oauth_states_expiry ON mercadopago_oauth_states(expires_at);
CREATE TABLE IF NOT EXISTS mercadopago_webhook_events (
 event_key VARCHAR(160) PRIMARY KEY,
 payment_id VARCHAR(80) NOT NULL,
 payload JSONB NOT NULL DEFAULT '{}'::jsonb,
 received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
COMMIT;
