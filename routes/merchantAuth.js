'use strict';

const express = require('express');
const crypto = require('crypto');
const { Pool } = require('pg');
const mercadoPago = require('../services/mercadoPagoService');
const { readSession: readCreatorSession } = require('./creatorAuth');

const router = express.Router();
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === 'production' || process.env.RENDER ? { rejectUnauthorized: false } : false,
  max: 5,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000
});
const COOKIE = 'merchant_session';
const STAFF_COOKIE = 'staff_session';
const WAITER_COOKIE = 'waiter_session';
const SESSION_SECONDS = 8 *  60 * 60;
const attempts = new Map();
const staffAttempts = new Map();
const waiterAttempts = new Map();
let schemaPromise;

function ensureSchema() {
  if (!schemaPromise) schemaPromise = pool.query(`
    CREATE TABLE IF NOT EXISTS merchant_users (
      id BIGSERIAL PRIMARY KEY,
      store_id VARCHAR(120) NOT NULL,
      email VARCHAR(254) NOT NULL,
      password_salt TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role VARCHAR(20) NOT NULL DEFAULT 'admin' CHECK (role IN ('admin')),
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(store_id,email)
    );
    CREATE INDEX IF NOT EXISTS merchant_users_email_idx ON merchant_users(LOWER(email));
    CREATE TABLE IF NOT EXISTS merchant_staff_codes (
      store_id VARCHAR(120) NOT NULL,
      area VARCHAR(20) NOT NULL CHECK (area IN ('kitchen','counter')),
      code_salt TEXT NOT NULL,
      code_hash TEXT NOT NULL,
      version BIGINT NOT NULL DEFAULT 1,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(store_id,area)
    );
    CREATE TABLE IF NOT EXISTS waiter_users (
      id BIGSERIAL PRIMARY KEY,
      store_id VARCHAR(120) NOT NULL,
      email VARCHAR(254) NOT NULL,
      full_name VARCHAR(160) NOT NULL,
      phone VARCHAR(40) NOT NULL,
      password_salt TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(store_id,email)
    );
    CREATE TABLE IF NOT EXISTS waiter_invites (
      token_hash CHAR(64) PRIMARY KEY,
      store_id VARCHAR(120) NOT NULL,
      created_by VARCHAR(254),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMPTZ NOT NULL,
      used_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS waiter_invites_store_expiry_idx ON waiter_invites(store_id,expires_at);
  `).catch(error => { schemaPromise = null; throw error; });
  return schemaPromise;
}
function cleanStoreId(value) {
  const s = String(value || '').trim();
  return /^[a-zA-Z0-9_-]{1,120}$/.test(s) ? s : null;
}
function cleanEmail(value) {
  const s = String(value || '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) && s.length <= 254 ? s : null;
}
function parseCookies(header) {
  return String(header || '').split(';').reduce((out, part) => {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    return out;
  }, {});
}
function sign(body) {
  const secret = String(process.env.MERCHANT_AUTH_SECRET || '');
  if (secret.length < 32) throw new Error('MERCHANT_AUTH_SECRET precisa ter pelo menos 32 caracteres.');
  return crypto.createHmac('sha256', secret).update(body).digest('base64url');
}
function sessionFromCookieHeader(header) {
  const token = parseCookies(header)[COOKIE] || '';
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  try {
    const expected = Buffer.from(sign(parts[0]), 'base64url');
    const supplied = Buffer.from(parts[1], 'base64url');
    if (expected.length !== supplied.length || !crypto.timingSafeEqual(expected, supplied)) return null;
    const payload = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    if (payload.role !== 'admin' || !payload.storeId || payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch (_) { return null; }
}
function signedToken(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return body + '.' + sign(body);
}
function verifySignedToken(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 2) return null;
  try {
    const expected = Buffer.from(sign(parts[0]), 'base64url');
    const supplied = Buffer.from(parts[1], 'base64url');
    if (expected.length !== supplied.length || !crypto.timingSafeEqual(expected, supplied)) return null;
    const payload = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    if (!payload.exp || payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch (_) { return null; }
}
function staffSessionFromCookieHeader(header) {
  try {
    const payload = verifySignedToken(parseCookies(header)[STAFF_COOKIE]);
    if (payload?.kind !== 'staff' || !['kitchen','counter'].includes(payload.area) || !payload.storeId || !payload.codeVersion) return null;
    return payload;
  } catch (_) { return null; }
}
function staffSessionFromWsTicket(ticket) {
  const payload = verifySignedToken(ticket);
  if (payload?.kind !== 'staff-ws' || !['kitchen','counter'].includes(payload.area) || !payload.storeId || !payload.codeVersion || !payload.sessionExp || payload.sessionExp < Math.floor(Date.now()/1000)) return null;
  return {kind:'staff',area:payload.area,storeId:payload.storeId,codeVersion:String(payload.codeVersion),exp:payload.sessionExp};
}
async function validateStaffSession(session) {
  if (!session || !['kitchen','counter'].includes(session.area) || !cleanStoreId(session.storeId) || !session.exp || session.exp < Math.floor(Date.now()/1000)) return false;
  try {
    await ensureSchema();
    const result = await pool.query('SELECT version FROM merchant_staff_codes WHERE store_id=$1 AND area=$2',[session.storeId,session.area]);
    return result.rowCount > 0 && String(result.rows[0].version) === String(session.codeVersion);
  } catch (_) { return false; }
}
function waiterSessionFromCookieHeader(header) {
  const payload=verifySignedToken(parseCookies(header)[WAITER_COOKIE]);
  if(payload?.kind!=='waiter'||!payload.waiterId||!cleanStoreId(payload.storeId)) return null;
  return payload;
}
function waiterWsSessionFromTicket(ticket) {
  const payload=verifySignedToken(ticket);
  if(payload?.kind==='waiter-ws'&&payload.waiterId&&cleanStoreId(payload.storeId)&&payload.sessionExp>=Math.floor(Date.now()/1000)) {
    return {kind:'waiter',waiterId:String(payload.waiterId),storeId:payload.storeId,exp:payload.sessionExp};
  }
  if(payload?.kind==='waiter-admin-ws'&&cleanStoreId(payload.storeId)) {
    return {kind:'merchant-waiter',role:'admin',storeId:payload.storeId,exp:payload.exp};
  }
  return null;
}
async function validateWaiterSession(session) {
  if(!session||session.kind!=='waiter'||!session.waiterId||!cleanStoreId(session.storeId)||!session.exp||session.exp<Math.floor(Date.now()/1000)) return null;
  try {
    await ensureSchema();
    const result=await pool.query('SELECT id,store_id,email,full_name,phone FROM waiter_users WHERE id=$1 AND store_id=$2 AND is_active=TRUE',[session.waiterId,session.storeId]);
    const row=result.rows[0];
    return row?{id:String(row.id),storeId:row.store_id,email:row.email,fullName:row.full_name,phone:row.phone}:null;
  } catch (_) { return null; }
}
function clearWaiterCookie(res) {
  res.clearCookie(WAITER_COOKIE,{httpOnly:true,secure:process.env.NODE_ENV==='production'||Boolean(process.env.RENDER),sameSite:'none',path:'/'});
}
function setWaiterCookie(res,user) {
  const token=signedToken({kind:'waiter',waiterId:String(user.id),storeId:user.store_id,exp:Math.floor(Date.now()/1000)+SESSION_SECONDS});
  res.cookie(WAITER_COOKIE,token,{httpOnly:true,secure:process.env.NODE_ENV==='production'||Boolean(process.env.RENDER),sameSite:'none',path:'/',maxAge:SESSION_SECONDS*1000});
}
function waiterRateLimited(req,res) {
  const ip=String(req.ip||req.socket?.remoteAddress||'unknown');
  const now=Date.now();
  const entry=waiterAttempts.get(ip)||{count:0,until:now+15*60*1000};
  if(entry.until<=now){entry.count=0;entry.until=now+15*60*1000;}
  if(entry.count>=10){waiterAttempts.set(ip,entry);res.status(429).json({success:false,error:'Muitas tentativas. Aguarde 15 minutos.'});return true;}
  entry.count++;waiterAttempts.set(ip,entry);return false;
}
function clearStaffCookie(res) {
  res.clearCookie(STAFF_COOKIE,{httpOnly:true,secure:process.env.NODE_ENV==='production'||Boolean(process.env.RENDER),sameSite:'none',path:'/'});
}
function staffLoginRateLimited(ip) {
  const now=Date.now();
  const entry=staffAttempts.get(ip)||{count:0,until:now+15*60*1000};
  if(entry.until<=now){entry.count=0;entry.until=now+15*60*1000;}
  if(entry.count>=8){staffAttempts.set(ip,entry);return true;}
  entry.count++;staffAttempts.set(ip,entry);return false;
}
function normalizeStaffCode(value) {
  const code=String(value||'').toUpperCase().replace(/[^A-F0-9]/g,'');
  return /^[A-F0-9]{12}$/.test(code)?code:null;
}
function requireMerchant(req, res, next) {
  if (!['GET','HEAD','OPTIONS'].includes(req.method)) {
    const origin = String(req.get('Origin') || '');
    const allowed = new Set((process.env.ALLOWED_APP_ORIGINS || 'https://delivery-day.netlify.app,https://vianabar-delivery.onrender.com,http://localhost:3002,http://127.0.0.1:3002').split(',').map(value => value.trim()).filter(Boolean));
    if (!allowed.has(origin)) return res.status(403).json({ success:false, error:'Origem não autorizada.' });
  }
  // A sessão assinada do criador concede acesso administrativo global às áreas internas.
  // O identificador da loja vem do contexto atual da tela; nunca é aceito como prova de login.
  const creator = readCreatorSession(req);
  if (creator) {
    const requestedStore = cleanStoreId(
      req.headers['x-creator-store-id'] || req.headers['x-store-id'] ||
      req.params?.storeId || req.query?.storeId || req.body?.storeId || 'main'
    ) || 'main';
    req.merchant = { ...creator, email: creator.sub, storeId: requestedStore, role: 'creator', isCreator: true };
    return next();
  }
  const session = sessionFromCookieHeader(req.headers.cookie);
  if (!session) return res.status(401).json({ success: false, error: 'Sessão do comerciante expirada. Entre novamente.' });
  req.merchant = session;
  next();
}
function setSession(res, user) {
  const body = Buffer.from(JSON.stringify({
    sub: String(user.id), email: user.email, storeId: user.store_id,
    role: user.role, exp: Math.floor(Date.now() / 1000) + SESSION_SECONDS
  })).toString('base64url');
  res.cookie(COOKIE, body + '.' + sign(body), {
    httpOnly: true, secure: process.env.NODE_ENV === 'production' || Boolean(process.env.RENDER),
    sameSite: 'none', path: '/', maxAge: SESSION_SECONDS * 1000
  });
}
function verifyPassword(password, saltHex, hashHex) {
  const actual = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), 64);
  const expected = Buffer.from(hashHex, 'hex');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}
function rateLimited(ip) {
  const now = Date.now();
  const entry = attempts.get(ip) || { count: 0, until: now + 15 * 60 * 1000 };
  if (entry.until <= now) { entry.count = 0; entry.until = now + 15 * 60 * 1000; }
  if (entry.count >= 8) { attempts.set(ip, entry); return true; }
  entry.count++;
  attempts.set(ip, entry);
  return false;
}

router.post('/register', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const ip = String(req.ip || req.socket?.remoteAddress || 'unknown');
  if (rateLimited(ip)) return res.status(429).json({ success: false, error: 'Muitas tentativas. Aguarde 15 minutos.' });
  const storeId = cleanStoreId(req.body?.storeId);
  const email = cleanEmail(req.body?.email);
  const password = String(req.body?.password || '');
  const mpCredentials = req.body?.mercadoPago && typeof req.body.mercadoPago === 'object' ? req.body.mercadoPago : {};
  const publicKey = String(mpCredentials.publicKey || '').trim();
  const accessToken = String(mpCredentials.accessToken || '').trim();
  const webhookSecret = String(mpCredentials.webhookSecret || '').trim();
  if (!storeId || !email || password.length < 6 || password.length > 200) {
    return res.status(400).json({ success: false, error: 'Informe loja válida, e-mail e senha com pelo menos 6 caracteres.' });
  }
  if (!publicKey || !accessToken || !webhookSecret) {
    return res.status(400).json({ success: false, error: 'Para concluir o cadastro, informe a Public Key, o Access Token e a chave secreta dos Webhooks da sua conta Mercado Pago.' });
  }
  try {
    await ensureSchema();
    const existingEmail = await pool.query('SELECT id FROM merchant_users WHERE LOWER(email)=LOWER($1) LIMIT 1', [email]);
    if (existingEmail.rowCount) return res.status(409).json({ success:false, error:'Este e-mail já possui cadastro. Entre com seu e-mail e senha.' });
    const existingStore = await pool.query('SELECT id FROM merchant_users WHERE store_id=$1 LIMIT 1', [storeId]);
    if (existingStore.rowCount) return res.status(409).json({ success:false, error:'Já existe uma conta para este estabelecimento. Entre com seu e-mail e senha.' });

    const establishment = req.body?.establishment && typeof req.body.establishment === 'object' ? req.body.establishment : {};
    const safeSettings = {
      establishmentName: String(establishment.establishmentName || storeId).slice(0,160),
      adminName: String(establishment.adminName || '').slice(0,160),
      email,
      establishmentPhone: String(establishment.phone || '').slice(0,40),
      cnpj: String(establishment.cnpj || '').slice(0,24),
      paymentProvider: 'mercadopago'
    };
    await pool.query("CREATE TABLE IF NOT EXISTS merchant_settings (store_id VARCHAR(120) PRIMARY KEY, settings JSONB NOT NULL DEFAULT '{}'::jsonb, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");

    const salt = crypto.randomBytes(16);
    const hash = crypto.scryptSync(password, salt, 64);
    const result = await pool.query(
      'INSERT INTO merchant_users(store_id,email,password_salt,password_hash) VALUES($1,$2,$3,$4) RETURNING id,store_id,email,role',
      [storeId, email, salt.toString('hex'), hash.toString('hex')]
    );

    try {
      await mercadoPago.verifyAndSaveCredentials(storeId, publicKey, accessToken, webhookSecret);
      await pool.query(
        'INSERT INTO merchant_settings(store_id,settings) VALUES($1,$2::jsonb) ON CONFLICT(store_id) DO UPDATE SET settings=merchant_settings.settings || EXCLUDED.settings, updated_at=NOW()',
        [storeId, JSON.stringify(safeSettings)]
      );
    } catch (credentialError) {
      await pool.query('DELETE FROM merchant_users WHERE id=$1', [result.rows[0].id]).catch(() => {});
      await pool.query('DELETE FROM merchant_settings WHERE store_id=$1', [storeId]).catch(() => {});
      await mercadoPago.pool.query('DELETE FROM mercadopago_merchant_accounts WHERE store_id=$1', [storeId]).catch(() => {});
      const rejected = Boolean(credentialError.response && credentialError.response.status >= 400 && credentialError.response.status < 500) ||
        /inválida|precisam ser da mesma modalidade|Informe a chave secreta/i.test(String(credentialError.message || ''));
      const message = credentialError.response?.status === 401 || credentialError.response?.status === 403
        ? 'Access Token recusado pelo Mercado Pago. Confira se as credenciais são da mesma conta.'
        : String(credentialError.message || 'Não foi possível validar as credenciais Mercado Pago.');
      return res.status(rejected ? 422 : 500).json({ success:false, error:message });
    }

    attempts.delete(ip);
    setSession(res, result.rows[0]);
    return res.status(201).json({ success:true, merchant:{ email, storeId }, paymentProvider:'mercadopago' });
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ success:false, error:'Já existe um administrador cadastrado para esta loja.' });
    console.error('[MERCHANT-AUTH] register:', error.message);
    return res.status(500).json({ success:false, error:'Não foi possível concluir o cadastro do comerciante.' });
  }
});

router.post('/login', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const ip = String(req.ip || req.socket?.remoteAddress || 'unknown');
  if (rateLimited(ip)) return res.status(429).json({ success: false, error: 'Muitas tentativas. Aguarde 15 minutos.' });
  const email = cleanEmail(req.body?.email);
  const password = String(req.body?.password || '');
  if (!email || !password) return res.status(400).json({ success: false, error: 'Informe e-mail e senha.' });
  try {
    await ensureSchema();
    const result = await pool.query(
      'SELECT id,store_id,email,password_salt,password_hash,role FROM merchant_users WHERE LOWER(email)=LOWER($1) AND is_active=TRUE ORDER BY id DESC LIMIT 10',
      [email]
    );
    const user = result.rows.find(candidate => verifyPassword(password, candidate.password_salt, candidate.password_hash));
    if (!user) {
      return res.status(401).json({ success: false, error: 'E-mail ou senha incorretos.' });
    }
    attempts.delete(ip);
    setSession(res, user);
    res.json({ success: true, merchant: { email: user.email, storeId: user.store_id } });
  } catch (error) {
    console.error('[MERCHANT-AUTH] login:', error.message);
    res.status(500).json({ success: false, error: 'Não foi possível validar o acesso.' });
  }
});
router.post('/staff-codes/:area/rotate', requireMerchant, async (req,res) => {
  res.set('Cache-Control','no-store');
  const area=String(req.params.area||'').toLowerCase();
  if(!['kitchen','counter'].includes(area)) return res.status(400).json({success:false,error:'Área de staff inválida.'});
  const storeId=cleanStoreId(req.merchant.storeId);
  if(!storeId) return res.status(400).json({success:false,error:'Loja inválida na sessão do administrador.'});
  try {
    await ensureSchema();
    const code=crypto.randomBytes(6).toString('hex').toUpperCase();
    const salt=crypto.randomBytes(16).toString('hex');
    const hash=crypto.scryptSync(code,salt,64).toString('hex');
    const result=await pool.query(
      `INSERT INTO merchant_staff_codes(store_id,area,code_salt,code_hash,version,updated_at)
       VALUES($1,$2,$3,$4,1,NOW())
       ON CONFLICT(store_id,area) DO UPDATE SET code_salt=EXCLUDED.code_salt,code_hash=EXCLUDED.code_hash,
         version=merchant_staff_codes.version+1,updated_at=NOW() RETURNING version`,
      [storeId,area,salt,hash]
    );
    return res.json({success:true,area,storeId,code:code.match(/.{1,4}/g).join('-'),version:String(result.rows[0].version)});
  } catch(error) {
    console.error('[MERCHANT-AUTH] rotate staff code:',error.message);
    return res.status(500).json({success:false,error:'Não foi possível gerar o código desta área.'});
  }
});

router.post('/staff-login', async (req,res) => {
  res.set('Cache-Control','no-store');
  const ip=String(req.ip||req.socket?.remoteAddress||'unknown');
  if(staffLoginRateLimited(ip)) return res.status(429).json({success:false,error:'Muitas tentativas. Aguarde 15 minutos antes de tentar novamente.'});
  const area=String(req.body?.area||'').toLowerCase();
  const storeId=cleanStoreId(req.body?.storeId);
  const code=normalizeStaffCode(req.body?.code);
  if(!['kitchen','counter'].includes(area)||!storeId||!code) return res.status(400).json({success:false,error:'Informe o link correto do setor e o código fornecido pelo administrador.'});
  try {
    await ensureSchema();
    const result=await pool.query('SELECT code_salt,code_hash,version FROM merchant_staff_codes WHERE store_id=$1 AND area=$2',[storeId,area]);
    const saved=result.rows[0];
    let valid=false;
    if(saved){
      const actual=crypto.scryptSync(code,saved.code_salt,64);
      const expected=Buffer.from(saved.code_hash,'hex');
      valid=actual.length===expected.length&&crypto.timingSafeEqual(actual,expected);
    }
    if(!valid) return res.status(401).json({success:false,error:'Código inválido para esta área. Confira se recebeu o código atual.'});
    staffAttempts.delete(ip);
    const payload={kind:'staff',area,storeId,codeVersion:String(saved.version),exp:Math.floor(Date.now()/1000)+SESSION_SECONDS};
    res.cookie(STAFF_COOKIE,signedToken(payload),{httpOnly:true,secure:process.env.NODE_ENV==='production'||Boolean(process.env.RENDER),sameSite:'none',path:'/',maxAge:SESSION_SECONDS*1000});
    return res.json({success:true,area,storeId,expiresIn:SESSION_SECONDS});
  } catch(error) {
    console.error('[MERCHANT-AUTH] staff login:',error.message);
    return res.status(500).json({success:false,error:'Não foi possível validar o código agora.'});
  }
});

router.get('/staff-session', async (req,res) => {
  res.set('Cache-Control','no-store');
  const area=String(req.query.area||'').toLowerCase();
  const session=staffSessionFromCookieHeader(req.headers.cookie);
  if(!session||session.area!==area||!(await validateStaffSession(session))){
    clearStaffCookie(res);
    return res.status(401).json({success:false,error:'Sessão deste setor ausente ou expirada.'});
  }
  return res.json({success:true,area:session.area,storeId:session.storeId,expiresAt:session.exp});
});

router.post('/staff-ws-ticket', async (req,res) => {
  res.set('Cache-Control','no-store');
  const session=staffSessionFromCookieHeader(req.headers.cookie);
  if(!session||!(await validateStaffSession(session))){
    clearStaffCookie(res);
    return res.status(401).json({success:false,error:'Sessão deste setor ausente ou expirada.'});
  }
  const ticket=signedToken({kind:'staff-ws',area:session.area,storeId:session.storeId,codeVersion:String(session.codeVersion),sessionExp:session.exp,exp:Math.floor(Date.now()/1000)+60});
  return res.json({success:true,ticket});
});

router.post('/staff-logout', (_req,res) => {
  clearStaffCookie(res);
  return res.json({success:true});
});

router.post('/waiter-invites', requireMerchant, async (req,res) => {
  res.set('Cache-Control','no-store');
  const storeId=cleanStoreId(req.merchant?.storeId);
  if(!storeId) return res.status(400).json({success:false,error:'Não foi possível identificar a loja autenticada.'});
  try {
    await ensureSchema();
    const token=crypto.randomBytes(32).toString('base64url');
    const expiresAt=new Date(Date.now()+7*24*60*60*1000);
    const tokenHash=crypto.createHash('sha256').update(token).digest('hex');
    await pool.query('INSERT INTO waiter_invites(token_hash,store_id,created_by,expires_at) VALUES($1,$2,$3,$4)',[tokenHash,storeId,String(req.merchant.email||'').slice(0,254),expiresAt]);
    return res.json({success:true,token,storeId,expiresAt:expiresAt.toISOString()});
  } catch(error) {
    console.error('[WAITER-AUTH] invite:',error.message);
    return res.status(500).json({success:false,error:'Não foi possível gerar o convite do garçom.'});
  }
});

router.get('/waiter-invites/:token', async (req,res) => {
  res.set('Cache-Control','no-store');
  const token=String(req.params.token||'');
  if(!/^[A-Za-z0-9_-]{40,60}$/.test(token)) return res.status(404).json({success:false,error:'Convite inválido ou expirado. Se já possui conta, entre abaixo com e-mail e senha; se ainda não se cadastrou, peça um novo convite.'});
  try {
    await ensureSchema();
    const hash=crypto.createHash('sha256').update(token).digest('hex');
    const result=await pool.query('SELECT store_id,expires_at FROM waiter_invites WHERE token_hash=$1 AND used_at IS NULL AND expires_at>NOW()',[hash]);
    const invite=result.rows[0];
    if(!invite) return res.status(410).json({success:false,error:'Este convite já foi usado ou expirou. Se já possui conta, entre abaixo com e-mail e senha; se ainda não se cadastrou, peça um novo convite.'});
    return res.json({success:true,storeId:invite.store_id,expiresAt:invite.expires_at});
  } catch(error) {
    console.error('[WAITER-AUTH] check invite:',error.message);
    return res.status(500).json({success:false,error:'Não foi possível verificar o convite agora.'});
  }
});

router.post('/waiter-register', async (req,res) => {
  res.set('Cache-Control','no-store');
  if(waiterRateLimited(req,res)) return;
  const token=String(req.body?.inviteToken||'');
  const email=cleanEmail(req.body?.email);
  const fullName=String(req.body?.fullName||'').trim();
  const phone=String(req.body?.phone||'').trim();
  const password=String(req.body?.password||'');
  if(!/^[A-Za-z0-9_-]{40,60}$/.test(token)||!email||fullName.length<2||fullName.length>160||phone.length<8||phone.length>40||password.length<8||password.length>200) {
    return res.status(400).json({success:false,error:'Informe nome, telefone, e-mail válido e senha com pelo menos 8 caracteres.'});
  }
  let client;
  try {
    await ensureSchema();
    client=await pool.connect();
    await client.query('BEGIN');
    const tokenHash=crypto.createHash('sha256').update(token).digest('hex');
    const inviteResult=await client.query('SELECT store_id FROM waiter_invites WHERE token_hash=$1 AND used_at IS NULL AND expires_at>NOW() FOR UPDATE',[tokenHash]);
    const invite=inviteResult.rows[0];
    if(!invite) {
      await client.query('ROLLBACK');
      return res.status(410).json({success:false,error:'Este convite já foi usado ou expirou. Se já possui conta, entre com e-mail e senha; caso contrário, peça um novo convite.'});
    }
    const salt=crypto.randomBytes(16);
    const passwordHash=crypto.scryptSync(password,salt,64).toString('hex');
    const result=await client.query(
      'INSERT INTO waiter_users(store_id,email,full_name,phone,password_salt,password_hash) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,store_id,email,full_name,phone',
      [invite.store_id,email,fullName,phone,salt.toString('hex'),passwordHash]
    );
    await client.query('UPDATE waiter_invites SET used_at=NOW() WHERE token_hash=$1',[tokenHash]);
    await client.query('COMMIT');
    const ip=String(req.ip||req.socket?.remoteAddress||'unknown');
    waiterAttempts.delete(ip);
    setWaiterCookie(res,result.rows[0]);
    const user=result.rows[0];
    return res.status(201).json({success:true,waiter:{id:String(user.id),storeId:user.store_id,email:user.email,fullName:user.full_name,phone:user.phone}});
  } catch(error) {
    if(client) await client.query('ROLLBACK').catch(()=>{});
    if(error.code==='23505') return res.status(409).json({success:false,error:'Este e-mail já está cadastrado para esta loja. Entre com sua conta ou use outro e-mail.'});
    console.error('[WAITER-AUTH] register:',error.message);
    return res.status(500).json({success:false,error:'Não foi possível concluir o cadastro do garçom.'});
  } finally { client?.release(); }
});

router.post('/waiter-login', async (req,res) => {
  res.set('Cache-Control','no-store');
  if(waiterRateLimited(req,res)) return;
  const storeId=cleanStoreId(req.body?.storeId);
  const email=cleanEmail(req.body?.email);
  const password=String(req.body?.password||'');
  if(!storeId||!email||!password||password.length>200) return res.status(400).json({success:false,error:'Informe seu e-mail e senha pelo link da loja.'});
  try {
    await ensureSchema();
    const result=await pool.query('SELECT id,store_id,email,full_name,phone,password_salt,password_hash FROM waiter_users WHERE store_id=$1 AND email=$2 AND is_active=TRUE LIMIT 1',[storeId,email]);
    const user=result.rows[0];
    const valid=user?verifyPassword(password,user.password_salt,user.password_hash):verifyPassword(password,'00'.repeat(16),'00'.repeat(64));
    if(!valid) return res.status(401).json({success:false,error:'E-mail ou senha incorretos para esta loja.'});
    waiterAttempts.delete(String(req.ip||req.socket?.remoteAddress||'unknown'));
    setWaiterCookie(res,user);
    return res.json({success:true,waiter:{id:String(user.id),storeId:user.store_id,email:user.email,fullName:user.full_name,phone:user.phone}});
  } catch(error) {
    console.error('[WAITER-AUTH] login:',error.message);
    return res.status(500).json({success:false,error:'Não foi possível validar o acesso do garçom.'});
  }
});

router.get('/waiter-session', async (req,res) => {
  res.set('Cache-Control','no-store');
  const session=waiterSessionFromCookieHeader(req.headers.cookie);
  const hasRequestedStore=Object.prototype.hasOwnProperty.call(req.query,'storeId');
  const requestedStore=cleanStoreId(req.query.storeId);
  if(!session||(hasRequestedStore&&(!requestedStore||requestedStore!==session.storeId))) {
    clearWaiterCookie(res);
    return res.status(401).json({success:false,error:'Sessão do garçom ausente ou expirada.'});
  }
  const waiter=await validateWaiterSession(session);
  if(!waiter) {
    clearWaiterCookie(res);
    return res.status(401).json({success:false,error:'Sessão do garçom ausente ou expirada.'});
  }
  return res.json({success:true,waiter,expiresAt:session.exp});
});

router.post('/waiter-ws-ticket', async (req,res) => {
  res.set('Cache-Control','no-store');
  const session=waiterSessionFromCookieHeader(req.headers.cookie);
  const waiter=await validateWaiterSession(session);
  if(!waiter) { clearWaiterCookie(res); return res.status(401).json({success:false,error:'Entre novamente na sua conta de garçom.'}); }
  const ticket=signedToken({kind:'waiter-ws',waiterId:waiter.id,storeId:waiter.storeId,sessionExp:session.exp,exp:Math.floor(Date.now()/1000)+60});
  return res.json({success:true,ticket});
});

router.post('/waiter-admin-ws-ticket', requireMerchant, (req,res) => {
  res.set('Cache-Control','no-store');
  const storeId=cleanStoreId(req.merchant?.storeId);
  if(!storeId) return res.status(400).json({success:false,error:'Loja inválida na sessão administrativa.'});
  const ticket=signedToken({kind:'waiter-admin-ws',storeId,exp:Math.floor(Date.now()/1000)+60});
  return res.json({success:true,ticket});
});

router.get('/waiters', requireMerchant, async (req,res) => {
  res.set('Cache-Control','no-store');
  try {
    await ensureSchema();
    const result=await pool.query('SELECT id,email,full_name,phone,created_at FROM waiter_users WHERE store_id=$1 AND is_active=TRUE ORDER BY created_at DESC',[req.merchant.storeId]);
    return res.json({success:true,waiters:result.rows.map(row=>({id:String(row.id),email:row.email,fullName:row.full_name,phone:row.phone,createdAt:row.created_at}))});
  } catch(error) {
    console.error('[WAITER-AUTH] list:',error.message);
    return res.status(500).json({success:false,error:'Não foi possível carregar os garçons cadastrados.'});
  }
});

router.post('/waiter-logout', (_req,res) => {
  clearWaiterCookie(res);
  return res.json({success:true});
});

router.get('/session', requireMerchant, (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ success: true, merchant: { email: req.merchant.email, storeId: req.merchant.storeId, role: req.merchant.role } });
});
router.post('/logout', (_req, res) => {
  res.clearCookie(COOKIE, { httpOnly: true, secure: process.env.NODE_ENV === 'production' || Boolean(process.env.RENDER), sameSite: 'none', path: '/' });
  res.json({ success: true });
});

module.exports = { router, requireMerchant, sessionFromCookieHeader, staffSessionFromCookieHeader, staffSessionFromWsTicket, validateStaffSession, waiterWsSessionFromTicket, validateWaiterSession, pool, ensureSchema };
