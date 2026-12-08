'use strict';
const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const pool = require('../services/wooviService').pool;
let schemaPromise;
function ensureSchema() {
  if (!schemaPromise) schemaPromise = pool.query(`
    CREATE TABLE IF NOT EXISTS motoboy_accounts (
      id BIGSERIAL PRIMARY KEY,
      name VARCHAR(160) NOT NULL,
      email VARCHAR(254) NOT NULL UNIQUE,
      phone VARCHAR(40) NOT NULL,
      cpf VARCHAR(20) NOT NULL UNIQUE,
      password_salt TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      vehicle JSONB NOT NULL DEFAULT '{}'::jsonb,
      cnh JSONB NOT NULL DEFAULT '{}'::jsonb,
      status VARCHAR(20) NOT NULL DEFAULT 'offline',
      stats JSONB NOT NULL DEFAULT '{"todayDeliveries":0,"totalDeliveries":0,"avgTime":25,"rating":5.0}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS motoboy_accounts_created_at_idx ON motoboy_accounts(created_at DESC);
  `).catch(error => { schemaPromise = null; throw error; });
  return schemaPromise;
}
function safeMotoboy(row) {
  return {
    id: String(row.id), name: row.name, email: row.email, phone: row.phone, cpf: row.cpf,
    vehicle: row.vehicle || {}, cnh: row.cnh || {}, status: row.status || 'offline',
    stats: row.stats || {}, createdAt: row.created_at
  };
}
function verifyPassword(password, saltHex, hashHex) {
  const actual = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), 64);
  const expected = Buffer.from(hashHex, 'hex');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}
router.post('/register', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const data = req.body || {};
  const name = String(data.name || '').trim().slice(0,160);
  const email = String(data.email || '').trim().toLowerCase();
  const phone = String(data.phone || '').trim().slice(0,40);
  const cpf = String(data.cpf || '').replace(/\D/g, '');
  const password = String(data.password || '');
  const vehicle = data.vehicle && typeof data.vehicle === 'object' ? data.vehicle : {};
  const cnh = data.cnh && typeof data.cnh === 'object' ? data.cnh : {};
  if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 ||
      !phone || cpf.length !== 11 || password.length < 6 || password.length > 200 ||
      !String(vehicle.model || '').trim() || !String(vehicle.plate || '').trim() ||
      !String(cnh.number || '').trim() || !String(cnh.category || '').trim()) {
    return res.status(400).json({success:false,error:'Confira os dados obrigatórios do cadastro.'});
  }
  try {
    await ensureSchema();
    const salt = crypto.randomBytes(16);
    const hash = crypto.scryptSync(password, salt, 64);
    const result = await pool.query(
      'INSERT INTO motoboy_accounts(name,email,phone,cpf,password_salt,password_hash,vehicle,cnh) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb) RETURNING id,name,email,phone,cpf,vehicle,cnh,status,stats,created_at',
      [name,email,phone,cpf,salt.toString('hex'),hash.toString('hex'),JSON.stringify(vehicle),JSON.stringify(cnh)]
    );
    return res.status(201).json({success:true,motoboy:safeMotoboy(result.rows[0])});
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({success:false,error:'Este e-mail ou CPF já está cadastrado.'});
    console.error('[MOTOBOY-AUTH] register:', error.message);
    return res.status(500).json({success:false,error:'Não foi possível salvar o cadastro do motoboy.'});
  }
});
router.post('/login', async (req,res) => {
  res.set('Cache-Control','no-store');
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  if (!email || !password) return res.status(400).json({success:false,error:'Informe e-mail e senha.'});
  try {
    await ensureSchema();
    const result = await pool.query('SELECT * FROM motoboy_accounts WHERE LOWER(email)=LOWER($1) LIMIT 1',[email]);
    const row = result.rows[0];
    if (!row || !verifyPassword(password,row.password_salt,row.password_hash)) {
      return res.status(401).json({success:false,error:'E-mail ou senha incorretos.'});
    }
    return res.json({success:true,motoboy:safeMotoboy(row)});
  } catch(error) {
    console.error('[MOTOBOY-AUTH] login:',error.message);
    return res.status(500).json({success:false,error:'Não foi possível validar o acesso.'});
  }
});
module.exports = router;
