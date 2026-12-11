'use strict';
const crypto = require('crypto');
const axios = require('axios');
const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === 'production' || process.env.RENDER ? { rejectUnauthorized: false } : false,
  max: 5, idleTimeoutMillis: 30000, connectionTimeoutMillis: 10000
});
const API = 'https://api.mercadopago.com';
let schemaPromise;

async function ensureSchema() {
  if (!schemaPromise) schemaPromise = pool.query(`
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
  `).catch(error => { schemaPromise = null; throw error; });
  return schemaPromise;
}

function encryptionKey() {
  const raw = String(process.env.PAYMENT_CREDENTIALS_ENCRYPTION_KEY || '');
  const value = /^[a-f0-9]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
  if (value.length !== 32) throw new Error('PAYMENT_CREDENTIALS_ENCRYPTION_KEY precisa conter 32 bytes.');
  return value;
}
function seal(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const data = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
  return { data, iv, tag: cipher.getAuthTag() };
}
function openSecret(data, iv, tag) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(iv));
  decipher.setAuthTag(Buffer.from(tag));
  return Buffer.concat([decipher.update(Buffer.from(data)), decipher.final()]).toString('utf8');
}
function validCredential(value, label, allowedPrefixes = ['APP_USR']) {
  const text = String(value || '').trim();
  const escaped = allowedPrefixes.join('|');
  const pattern = new RegExp('^(?:' + escaped + ')-[A-Za-z0-9_-]+
async function verifyAndSaveCredentials(storeId, publicKeyInput, accessTokenInput, webhookSecretInput) {
  await ensureSchema();
  // A Public Key de teste pode começar com TEST-, enquanto o Access Token
  // de teste também começa com APP_USR-. Os prefixos não devem ser comparados.
  const publicKey = validCredential(publicKeyInput, 'Public Key', ['APP_USR', 'TEST']);
  const accessToken = validCredential(accessTokenInput, 'Access Token', ['APP_USR']);
  const webhookSecret = String(webhookSecretInput || '').trim();
  if (webhookSecret.length < 16 || webhookSecret.length > 500) {
    throw new Error('Informe a chave secreta de assinatura dos Webhooks desta aplicação Mercado Pago.');
  }
  const response = await axios.get(API + '/users/me', {
    timeout: 15000, headers: { Authorization: 'Bearer ' + accessToken }
  });
  const userId = String(response.data?.id || '');
  if (!userId) throw new Error('O Mercado Pago não identificou a conta vinculada ao Access Token.');
  const encrypted = seal(accessToken);
  const encryptedWebhook = seal(webhookSecret);
  await pool.query(
    `INSERT INTO mercadopago_merchant_accounts
      (store_id,provider_user_id,public_key,access_token_ciphertext,access_token_iv,access_token_tag,
       webhook_secret_ciphertext,webhook_secret_iv,webhook_secret_tag,status,updated_at)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'active',NOW())
     ON CONFLICT(store_id) DO UPDATE SET
       provider_user_id=EXCLUDED.provider_user_id, public_key=EXCLUDED.public_key,
       access_token_ciphertext=EXCLUDED.access_token_ciphertext,
       access_token_iv=EXCLUDED.access_token_iv, access_token_tag=EXCLUDED.access_token_tag,
       webhook_secret_ciphertext=EXCLUDED.webhook_secret_ciphertext,
       webhook_secret_iv=EXCLUDED.webhook_secret_iv,webhook_secret_tag=EXCLUDED.webhook_secret_tag,
       refresh_token_ciphertext=NULL,refresh_token_iv=NULL,refresh_token_tag=NULL,
       expires_at=NULL,status='active',last_error=NULL,updated_at=NOW()`,
    [storeId,userId,publicKey,encrypted.data,encrypted.iv,encrypted.tag,encryptedWebhook.data,encryptedWebhook.iv,encryptedWebhook.tag]
  );
  return { userId, nickname: String(response.data.nickname || '') };
}
async function getAccount(storeId) {
  await ensureSchema();
  const result = await pool.query(
    `SELECT store_id,provider_user_id,public_key,status,updated_at,webhook_secret_ciphertext
     FROM mercadopago_merchant_accounts WHERE store_id=$1 AND status='active'
       AND public_key IS NOT NULL AND webhook_secret_ciphertext IS NOT NULL`,
    [storeId]
  );
  return result.rows[0] || null;
}
async function accessTokenForStore(storeId) {
  await ensureSchema();
  const result = await pool.query(
    `SELECT * FROM mercadopago_merchant_accounts WHERE store_id=$1 AND status='active'`,
    [storeId]
  );
  const account = result.rows[0];
  if (!account) throw new Error('Este estabelecimento ainda não cadastrou as credenciais do Mercado Pago.');
  return { token: openSecret(account.access_token_ciphertext,account.access_token_iv,account.access_token_tag), account };
}
async function createPixPayment({ storeId, orderId, amountCents, description, payer }) {
  const { token } = await accessTokenForStore(storeId);
  // A API Pix exige payer.email. Não interrompa o checkout para pedir dados extras:
  // priorize um e-mail já cadastrado; se não houver, use um identificador técnico por pedido.
  const suppliedEmail = String(payer?.email || '').trim().toLowerCase();
  const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(suppliedEmail)
    ? suppliedEmail
    : 'cliente-' + String(orderId).replace(/[^a-z0-9]/gi, '').toLowerCase() + '@deliveryday.app';
  const fullName = String(payer?.name || 'Cliente').trim().split(/\s+/);
  const firstName = fullName.shift() || 'Cliente';
  const lastName = fullName.join(' ') || 'Delivery Day';
  const base = String(process.env.PUBLIC_API_URL || 'https://vianabar-delivery.onrender.com').replace(/\/$/, '');
  const body = {
    transaction_amount: Number(amountCents) / 100,
    description: String(description || ('Pedido Delivery Day ' + orderId)).slice(0, 250),
    payment_method_id: 'pix',
    external_reference: String(orderId),
    metadata: { store_id: String(storeId), order_id: String(orderId) },
    notification_url: base + '/mercadopago/webhook',
    payer: { email, first_name: firstName, last_name: lastName }
  };
  if (String(payer?.cpf || '').replace(/\D/g, '').length === 11) {
    body.payer.identification = { type: 'CPF', number: String(payer.cpf).replace(/\D/g, '') };
  }
  let response;
  try {
    response = await axios.post(API + '/v1/payments', body, {
      timeout: 20000,
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
        'X-Idempotency-Key': String(orderId)
      }
    });
  } catch (error) {
    const api = error.response?.data || {};
    const causes = Array.isArray(api.cause)
      ? api.cause.map(item => ({
          code: item?.code ?? null,
          description: String(item?.description || '').slice(0, 300)
        }))
      : [];
    const credentialType = token.startsWith('APP_USR-') ? 'APP_USR' :
      token.startsWith('TEST-') ? 'TEST' : 'unknown';
    const details = {
      httpStatus: error.response?.status || null,
      apiError: api.error || null,
      apiMessage: api.message || null,
      causes,
      credentialType
    };
    const diagnostic = new Error('Mercado Pago Pix API: ' + JSON.stringify(details));
    diagnostic.status = error.response?.status || null;
    throw diagnostic;
  }
  const data = response.data || {};
  const transaction = data.point_of_interaction?.transaction_data || {};
  const brCode = String(transaction.qr_code || '');
  if (!data.id || !brCode) throw new Error('O Mercado Pago não retornou o QR Code e o Pix Copia e Cola. Nenhuma cobrança utilizável foi criada.');
  return {
    provider: 'mercadopago', providerChargeId: String(data.id),
    status: String(data.status || 'pending'), brCode,
    qrCodeImage: transaction.qr_code_base64 ? 'data:image/png;base64,' + transaction.qr_code_base64 : null,
    paymentLinkUrl: transaction.ticket_url || null,
    expiresAt: data.date_of_expiration || null, payload: data
  };
}

async function createPreference({ storeId, orderId, amountCents, description }) {
  const { token } = await accessTokenForStore(storeId);
  const base = String(process.env.PUBLIC_API_URL || 'https://vianabar-delivery.onrender.com').replace(/\/$/, '');
  const body = {
    items: [{ id:String(orderId), title:String(description || ('Pedido Delivery Day ' + orderId)).slice(0,250),
      quantity:1, currency_id:'BRL', unit_price:Number(amountCents)/100 }],
    external_reference:String(orderId),
    metadata:{ store_id:String(storeId), order_id:String(orderId) },
    notification_url:base + '/mercadopago/webhook'
  };
  const back = String(process.env.MERCADOPAGO_BACK_URL || 'https://delivery-day.netlify.app/').trim();
  if (/^https:\/\//i.test(back)) {
    body.back_urls = { success:back, pending:back, failure:back };
    body.auto_return = 'approved';
  }
  const response = await axios.post(API + '/checkout/preferences',body,{
    timeout:20000,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'}
  });
  const sandbox = token.startsWith('TEST-');
  const url = sandbox ? response.data?.sandbox_init_point : response.data?.init_point;
  if (!url || !/^https:\/\//i.test(url)) throw new Error('O Mercado Pago não retornou um link de checkout válido para as credenciais informadas.');
  return { preferenceId:String(response.data.id),paymentLinkUrl:url,sandboxPaymentLinkUrl:response.data.sandbox_init_point||null,payload:response.data };
}
async function tokensForSeller(sellerId) {
  await ensureSchema();
  const result = await pool.query(
    `SELECT store_id,access_token_ciphertext,access_token_iv,access_token_tag,
       webhook_secret_ciphertext,webhook_secret_iv,webhook_secret_tag
     FROM mercadopago_merchant_accounts WHERE provider_user_id=$1 AND status='active'
     ORDER BY updated_at DESC`,
    [String(sellerId || '')]
  );
  return result.rows.map(account => ({
    storeId:account.store_id,
    token:openSecret(account.access_token_ciphertext,account.access_token_iv,account.access_token_tag),
    webhookSecret:openSecret(account.webhook_secret_ciphertext,account.webhook_secret_iv,account.webhook_secret_tag)
  }));
}

async function fetchPayment(paymentId, token) {
  const response = await axios.get(API + '/v1/payments/' + encodeURIComponent(paymentId),{
    timeout:15000,headers:{Authorization:'Bearer '+token}
  });
  return response.data;
}
function verifyWebhookSignature(req, secret) {
  const signature = String(req.get('x-signature') || '');
  const requestId = String(req.get('x-request-id') || '');
  const dataId = String(req.query['data.id'] || '').toLowerCase();
  const parts = Object.fromEntries(signature.split(',').map(part => part.trim().split('=')));
  if (!parts.ts || !parts.v1 || !dataId || !requestId || !secret) return false;
  const manifest = 'id:' + dataId + ';request-id:' + requestId + ';ts:' + parts.ts + ';';
  const expected = crypto.createHmac('sha256', secret).update(manifest).digest('hex');
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(parts.v1, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = { pool,ensureSchema,verifyAndSaveCredentials,getAccount,accessTokenForStore,createPreference,createPixPayment,tokensForSeller,fetchPayment,verifyWebhookSignature };
);
  if (!text || text.length > 500 || !pattern.test(text)) {
    throw new Error(label + ' inválida. Copie a credencial completa no painel do Mercado Pago.');
  }
  return text;
}
async function verifyAndSaveCredentials(storeId, publicKeyInput, accessTokenInput, webhookSecretInput) {
  await ensureSchema();
  const publicKey = validCredential(publicKeyInput, 'Public Key');
  const accessToken = validCredential(accessTokenInput, 'Access Token');
  if (publicKey.split('-')[0] !== accessToken.split('-')[0]) {
    throw new Error('Public Key e Access Token precisam ser da mesma modalidade: ambas de teste ou ambas de produção.');
  }
  const webhookSecret = String(webhookSecretInput || '').trim();
  if (webhookSecret.length < 16 || webhookSecret.length > 500) {
    throw new Error('Informe a chave secreta de assinatura dos Webhooks desta aplicação Mercado Pago.');
  }
  const response = await axios.get(API + '/users/me', {
    timeout: 15000, headers: { Authorization: 'Bearer ' + accessToken }
  });
  const userId = String(response.data?.id || '');
  if (!userId) throw new Error('O Mercado Pago não identificou a conta vinculada ao Access Token.');
  const encrypted = seal(accessToken);
  const encryptedWebhook = seal(webhookSecret);
  await pool.query(
    `INSERT INTO mercadopago_merchant_accounts
      (store_id,provider_user_id,public_key,access_token_ciphertext,access_token_iv,access_token_tag,
       webhook_secret_ciphertext,webhook_secret_iv,webhook_secret_tag,status,updated_at)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'active',NOW())
     ON CONFLICT(store_id) DO UPDATE SET
       provider_user_id=EXCLUDED.provider_user_id, public_key=EXCLUDED.public_key,
       access_token_ciphertext=EXCLUDED.access_token_ciphertext,
       access_token_iv=EXCLUDED.access_token_iv, access_token_tag=EXCLUDED.access_token_tag,
       webhook_secret_ciphertext=EXCLUDED.webhook_secret_ciphertext,
       webhook_secret_iv=EXCLUDED.webhook_secret_iv,webhook_secret_tag=EXCLUDED.webhook_secret_tag,
       refresh_token_ciphertext=NULL,refresh_token_iv=NULL,refresh_token_tag=NULL,
       expires_at=NULL,status='active',last_error=NULL,updated_at=NOW()`,
    [storeId,userId,publicKey,encrypted.data,encrypted.iv,encrypted.tag,encryptedWebhook.data,encryptedWebhook.iv,encryptedWebhook.tag]
  );
  return { userId, nickname: String(response.data.nickname || '') };
}
async function getAccount(storeId) {
  await ensureSchema();
  const result = await pool.query(
    `SELECT store_id,provider_user_id,public_key,status,updated_at,webhook_secret_ciphertext
     FROM mercadopago_merchant_accounts WHERE store_id=$1 AND status='active'
       AND public_key IS NOT NULL AND webhook_secret_ciphertext IS NOT NULL`,
    [storeId]
  );
  return result.rows[0] || null;
}
async function accessTokenForStore(storeId) {
  await ensureSchema();
  const result = await pool.query(
    `SELECT * FROM mercadopago_merchant_accounts WHERE store_id=$1 AND status='active'`,
    [storeId]
  );
  const account = result.rows[0];
  if (!account) throw new Error('Este estabelecimento ainda não cadastrou as credenciais do Mercado Pago.');
  return { token: openSecret(account.access_token_ciphertext,account.access_token_iv,account.access_token_tag), account };
}
async function createPixPayment({ storeId, orderId, amountCents, description, payer }) {
  const { token } = await accessTokenForStore(storeId);
  // A API Pix exige payer.email. Não interrompa o checkout para pedir dados extras:
  // priorize um e-mail já cadastrado; se não houver, use um identificador técnico por pedido.
  const suppliedEmail = String(payer?.email || '').trim().toLowerCase();
  const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(suppliedEmail)
    ? suppliedEmail
    : 'cliente-' + String(orderId).replace(/[^a-z0-9]/gi, '').toLowerCase() + '@deliveryday.app';
  const fullName = String(payer?.name || 'Cliente').trim().split(/\s+/);
  const firstName = fullName.shift() || 'Cliente';
  const lastName = fullName.join(' ') || 'Delivery Day';
  const base = String(process.env.PUBLIC_API_URL || 'https://vianabar-delivery.onrender.com').replace(/\/$/, '');
  const body = {
    transaction_amount: Number(amountCents) / 100,
    description: String(description || ('Pedido Delivery Day ' + orderId)).slice(0, 250),
    payment_method_id: 'pix',
    external_reference: String(orderId),
    metadata: { store_id: String(storeId), order_id: String(orderId) },
    notification_url: base + '/mercadopago/webhook',
    payer: { email, first_name: firstName, last_name: lastName }
  };
  if (String(payer?.cpf || '').replace(/\D/g, '').length === 11) {
    body.payer.identification = { type: 'CPF', number: String(payer.cpf).replace(/\D/g, '') };
  }
  const response = await axios.post(API + '/v1/payments', body, {
    timeout: 20000,
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
      'X-Idempotency-Key': String(orderId)
    }
  });
  const data = response.data || {};
  const transaction = data.point_of_interaction?.transaction_data || {};
  const brCode = String(transaction.qr_code || '');
  if (!data.id || !brCode) throw new Error('O Mercado Pago não retornou o QR Code e o Pix Copia e Cola. Nenhuma cobrança utilizável foi criada.');
  return {
    provider: 'mercadopago', providerChargeId: String(data.id),
    status: String(data.status || 'pending'), brCode,
    qrCodeImage: transaction.qr_code_base64 ? 'data:image/png;base64,' + transaction.qr_code_base64 : null,
    paymentLinkUrl: transaction.ticket_url || null,
    expiresAt: data.date_of_expiration || null, payload: data
  };
}

async function createPreference({ storeId, orderId, amountCents, description }) {
  const { token } = await accessTokenForStore(storeId);
  const base = String(process.env.PUBLIC_API_URL || 'https://vianabar-delivery.onrender.com').replace(/\/$/, '');
  const body = {
    items: [{ id:String(orderId), title:String(description || ('Pedido Delivery Day ' + orderId)).slice(0,250),
      quantity:1, currency_id:'BRL', unit_price:Number(amountCents)/100 }],
    external_reference:String(orderId),
    metadata:{ store_id:String(storeId), order_id:String(orderId) },
    notification_url:base + '/mercadopago/webhook'
  };
  const back = String(process.env.MERCADOPAGO_BACK_URL || 'https://delivery-day.netlify.app/').trim();
  if (/^https:\/\//i.test(back)) {
    body.back_urls = { success:back, pending:back, failure:back };
    body.auto_return = 'approved';
  }
  const response = await axios.post(API + '/checkout/preferences',body,{
    timeout:20000,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'}
  });
  const sandbox = token.startsWith('TEST-');
  const url = sandbox ? response.data?.sandbox_init_point : response.data?.init_point;
  if (!url || !/^https:\/\//i.test(url)) throw new Error('O Mercado Pago não retornou um link de checkout válido para as credenciais informadas.');
  return { preferenceId:String(response.data.id),paymentLinkUrl:url,sandboxPaymentLinkUrl:response.data.sandbox_init_point||null,payload:response.data };
}
async function tokensForSeller(sellerId) {
  await ensureSchema();
  const result = await pool.query(
    `SELECT store_id,access_token_ciphertext,access_token_iv,access_token_tag,
       webhook_secret_ciphertext,webhook_secret_iv,webhook_secret_tag
     FROM mercadopago_merchant_accounts WHERE provider_user_id=$1 AND status='active'
     ORDER BY updated_at DESC`,
    [String(sellerId || '')]
  );
  return result.rows.map(account => ({
    storeId:account.store_id,
    token:openSecret(account.access_token_ciphertext,account.access_token_iv,account.access_token_tag),
    webhookSecret:openSecret(account.webhook_secret_ciphertext,account.webhook_secret_iv,account.webhook_secret_tag)
  }));
}

async function fetchPayment(paymentId, token) {
  const response = await axios.get(API + '/v1/payments/' + encodeURIComponent(paymentId),{
    timeout:15000,headers:{Authorization:'Bearer '+token}
  });
  return response.data;
}
function verifyWebhookSignature(req, secret) {
  const signature = String(req.get('x-signature') || '');
  const requestId = String(req.get('x-request-id') || '');
  const dataId = String(req.query['data.id'] || '').toLowerCase();
  const parts = Object.fromEntries(signature.split(',').map(part => part.trim().split('=')));
  if (!parts.ts || !parts.v1 || !dataId || !requestId || !secret) return false;
  const manifest = 'id:' + dataId + ';request-id:' + requestId + ';ts:' + parts.ts + ';';
  const expected = crypto.createHmac('sha256', secret).update(manifest).digest('hex');
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(parts.v1, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = { pool,ensureSchema,verifyAndSaveCredentials,getAccount,accessTokenForStore,createPreference,createPixPayment,tokensForSeller,fetchPayment,verifyWebhookSignature };
