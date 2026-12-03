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
      store_id VARCHAR(120) PRIMARY KEY, provider_user_id VARCHAR(80) NOT NULL UNIQUE, public_key TEXT,
      access_token_ciphertext BYTEA NOT NULL, access_token_iv BYTEA NOT NULL, access_token_tag BYTEA NOT NULL,
      refresh_token_ciphertext BYTEA NOT NULL, refresh_token_iv BYTEA NOT NULL, refresh_token_tag BYTEA NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL, status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK(status IN ('active','error','disconnected')),
      last_error TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS mercadopago_oauth_states (
      state_hash CHAR(64) PRIMARY KEY, store_id VARCHAR(120) NOT NULL, expires_at TIMESTAMPTZ NOT NULL,
      code_verifier_ciphertext BYTEA, code_verifier_iv BYTEA, code_verifier_tag BYTEA,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE mercadopago_oauth_states ADD COLUMN IF NOT EXISTS code_verifier_ciphertext BYTEA;
    ALTER TABLE mercadopago_oauth_states ADD COLUMN IF NOT EXISTS code_verifier_iv BYTEA;
    ALTER TABLE mercadopago_oauth_states ADD COLUMN IF NOT EXISTS code_verifier_tag BYTEA;
    CREATE INDEX IF NOT EXISTS idx_mercadopago_oauth_states_expiry ON mercadopago_oauth_states(expires_at);
    CREATE TABLE IF NOT EXISTS mercadopago_webhook_events (
      event_key VARCHAR(160) PRIMARY KEY, payment_id VARCHAR(80) NOT NULL,
      payload JSONB NOT NULL DEFAULT '{}'::jsonb, received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `).catch(error => { schemaPromise=null; throw error; });
  return schemaPromise;
}


function key() {
  const raw = String(process.env.PAYMENT_CREDENTIALS_ENCRYPTION_KEY || '');
  const value = /^[a-f0-9]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
  if (value.length !== 32) throw new Error('PAYMENT_CREDENTIALS_ENCRYPTION_KEY precisa conter 32 bytes.');
  return value;
}
function seal(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
  return { data, iv, tag: cipher.getAuthTag() };
}
function openSecret(data, iv, tag) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv));
  decipher.setAuthTag(Buffer.from(tag));
  return Buffer.concat([decipher.update(Buffer.from(data)), decipher.final()]).toString('utf8');
}
function encryptValue(value) { return seal(value); }
function decryptValue(row) { return openSecret(row.ciphertext, row.iv, row.tag); }
function createPkce() {
  const verifier = crypto.randomBytes(48).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}
function credentials() {
  const clientId = String(process.env.MERCADOPAGO_CLIENT_ID || '').trim();
  const clientSecret = String(process.env.MERCADOPAGO_CLIENT_SECRET || '').trim();
  const redirectUri = String(process.env.MERCADOPAGO_REDIRECT_URI || '').trim();
  if (!clientId || !clientSecret || !redirectUri) throw new Error('Configure MERCADOPAGO_CLIENT_ID, MERCADOPAGO_CLIENT_SECRET e MERCADOPAGO_REDIRECT_URI no Render.');
  return { clientId, clientSecret, redirectUri };
}
async function exchangeToken(body) {
  const c = credentials();
  const payload = { ...body, client_id: c.clientId, client_secret: c.clientSecret };
  if (body.grant_type === 'authorization_code') payload.redirect_uri = c.redirectUri;
  const response = await axios.post(API + '/oauth/token', payload, { timeout: 20000, headers: { 'Content-Type': 'application/json' } });
  return response.data;
}
async function saveAccount(storeId, token) {
  await ensureSchema();
  if (!token.access_token || !token.refresh_token || !token.user_id) throw new Error('O Mercado Pago não retornou os dados obrigatórios de autorização.');
  const access = seal(token.access_token);
  const refresh = seal(token.refresh_token);
  const expiresAt = new Date(Date.now() + Number(token.expires_in || 15552000) * 1000);
  await pool.query(
    `INSERT INTO mercadopago_merchant_accounts
      (store_id,provider_user_id,public_key,access_token_ciphertext,access_token_iv,access_token_tag,
       refresh_token_ciphertext,refresh_token_iv,refresh_token_tag,expires_at,status,updated_at)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'active',NOW())
     ON CONFLICT(store_id) DO UPDATE SET provider_user_id=EXCLUDED.provider_user_id,
       public_key=EXCLUDED.public_key,access_token_ciphertext=EXCLUDED.access_token_ciphertext,
       access_token_iv=EXCLUDED.access_token_iv,access_token_tag=EXCLUDED.access_token_tag,
       refresh_token_ciphertext=EXCLUDED.refresh_token_ciphertext,refresh_token_iv=EXCLUDED.refresh_token_iv,
       refresh_token_tag=EXCLUDED.refresh_token_tag,expires_at=EXCLUDED.expires_at,status='active',
       last_error=NULL,updated_at=NOW()`,
    [storeId,String(token.user_id),token.public_key || null,access.data,access.iv,access.tag,
      refresh.data,refresh.iv,refresh.tag,expiresAt]
  );
}
async function getAccount(storeId) {
  await ensureSchema();
  const result = await pool.query('SELECT * FROM mercadopago_merchant_accounts WHERE store_id=$1 AND status=\'active\'', [storeId]);
  return result.rows[0] || null;
}
async function accessTokenForStore(storeId) {
  let account = await getAccount(storeId);
  if (!account) throw new Error('Este estabelecimento ainda não conectou sua conta Mercado Pago.');
  if (new Date(account.expires_at).getTime() > Date.now() + 5 * 60 * 1000) {
    return { token: openSecret(account.access_token_ciphertext,account.access_token_iv,account.access_token_tag), account };
  }
  const refreshToken = openSecret(account.refresh_token_ciphertext,account.refresh_token_iv,account.refresh_token_tag);
  try {
    const refreshed = await exchangeToken({ grant_type:'refresh_token', refresh_token:refreshToken });
    await saveAccount(storeId, refreshed);
    account = await getAccount(storeId);
    return { token:openSecret(account.access_token_ciphertext,account.access_token_iv,account.access_token_tag), account };
  } catch (error) {
    await pool.query("UPDATE mercadopago_merchant_accounts SET status='error',last_error=$2,updated_at=NOW() WHERE store_id=$1",
      [storeId,String(error.response?.data?.message || error.message).slice(0,500)]);
    throw new Error('A autorização do Mercado Pago expirou ou foi revogada. Conecte a conta novamente.');
  }
}
async function createPreference({ storeId, orderId, amountCents, description }) {
  await ensureSchema();
  const { token } = await accessTokenForStore(storeId);
  const base = String(process.env.PUBLIC_API_URL || 'https://vianabar-delivery.onrender.com').replace(/\/$/,'');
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
  const response = await axios.post(API + '/checkout/preferences', body, {
    timeout:20000, headers:{ Authorization:'Bearer ' + token, 'Content-Type':'application/json' }
  });
  const url = response.data?.init_point;
  if (!url || !/^https:\/\//i.test(url)) throw new Error('O Mercado Pago não retornou um link de checkout válido.');
  return { preferenceId:String(response.data.id), paymentLinkUrl:url, sandboxPaymentLinkUrl:response.data.sandbox_init_point || null, payload:response.data };
}
function verifyWebhook(req) {
  const secret = String(process.env.MERCADOPAGO_WEBHOOK_SECRET || '');
  if (!secret) throw new Error('MERCADOPAGO_WEBHOOK_SECRET não está configurado.');
  const signature = String(req.get('x-signature') || '');
  const requestId = String(req.get('x-request-id') || '');
  const dataId = String(req.query['data.id'] || req.body?.data?.id || '').toLowerCase();
  const parts = Object.fromEntries(signature.split(',').map(part => part.trim().split('=')));
  if (!parts.ts || !parts.v1 || !dataId || !requestId) throw new Error('Assinatura do webhook incompleta.');
  const manifest = 'id:' + dataId + ';request-id:' + requestId + ';ts:' + parts.ts + ';';
  const expected = crypto.createHmac('sha256',secret).update(manifest).digest('hex');
  const a=Buffer.from(expected,'hex'), b=Buffer.from(parts.v1,'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a,b)) throw new Error('Assinatura do webhook do Mercado Pago inválida.');
  return { paymentId:String(req.body?.data?.id || req.query['data.id']), sellerId:String(req.body?.user_id || '') };
}
async function tokenForSeller(sellerId) {
  await ensureSchema();
  const result = await pool.query("SELECT store_id FROM mercadopago_merchant_accounts WHERE provider_user_id=$1 AND status='active'",[sellerId]);
  if (!result.rowCount) throw new Error('Conta vendedora não localizada para o webhook.');
  const storeId=result.rows[0].store_id;
  return { storeId, ...(await accessTokenForStore(storeId)) };
}
async function fetchPayment(paymentId, token) {
  const response = await axios.get(API + '/v1/payments/' + encodeURIComponent(paymentId), {
    timeout:15000, headers:{Authorization:'Bearer '+token}
  });
  return response.data;
}
module.exports = { pool, ensureSchema, credentials, exchangeToken, saveAccount, getAccount, accessTokenForStore,
  createPreference, verifyWebhook, tokenForSeller, fetchPayment, encryptValue, decryptValue, createPkce };
