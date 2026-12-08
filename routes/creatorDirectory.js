'use strict';
const express = require('express');
const router = express.Router();
const pool = require('../services/wooviService').pool;
const { readSession } = require('./creatorAuth');
const merchantAuth = require('./merchantAuth');
function requireCreator(req,res,next) {
  if (!readSession(req)) return res.status(401).json({success:false,error:'Acesso administrativo não autorizado.'});
  next();
}
router.get('/', requireCreator, async (_req,res) => {
  res.set('Cache-Control','no-store');
  try {
    await merchantAuth.ensureSchema();
    await pool.query("CREATE TABLE IF NOT EXISTS merchant_settings (store_id VARCHAR(120) PRIMARY KEY, settings JSONB NOT NULL DEFAULT '{}'::jsonb, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
    await pool.query("CREATE TABLE IF NOT EXISTS motoboy_accounts (id BIGSERIAL PRIMARY KEY, name VARCHAR(160) NOT NULL, email VARCHAR(254) NOT NULL UNIQUE, phone VARCHAR(40) NOT NULL, cpf VARCHAR(20) NOT NULL UNIQUE, password_salt TEXT NOT NULL, password_hash TEXT NOT NULL, vehicle JSONB NOT NULL DEFAULT '{}'::jsonb, cnh JSONB NOT NULL DEFAULT '{}'::jsonb, status VARCHAR(20) NOT NULL DEFAULT 'offline', stats JSONB NOT NULL DEFAULT '{\"todayDeliveries\":0,\"totalDeliveries\":0,\"avgTime\":25,\"rating\":5.0}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
    const [merchants,motoboys] = await Promise.all([
      pool.query(`
        SELECT mu.id,mu.store_id,mu.email,mu.is_active,mu.created_at,
               ms.settings
        FROM merchant_users mu
        LEFT JOIN merchant_settings ms ON ms.store_id=mu.store_id
        ORDER BY mu.created_at DESC
      `),
      pool.query(`
        SELECT id,name,email,phone,cpf,vehicle,cnh,status,stats,created_at
        FROM motoboy_accounts ORDER BY created_at DESC
      `)
    ]);
    const merchantList = merchants.rows.map(row => {
      const settings = row.settings || {};
      return {
        id:String(row.id), storeId:row.store_id, email:row.email,
        name:String(settings.adminName || settings.establishmentName || row.store_id),
        establishment:String(settings.establishmentName || row.store_id),
        phone:String(settings.establishmentPhone || ''),
        cnpj:String(settings.cnpj || ''),
        status:row.is_active ? 'active' : 'suspended',
        createdAt:row.created_at
      };
    });
    const motoboyList = motoboys.rows.map(row => ({
      id:String(row.id),name:row.name,email:row.email,phone:row.phone,cpf:row.cpf,
      vehicle:row.vehicle || {},cnh:row.cnh || {},status:row.status || 'offline',
      stats:row.stats || {},createdAt:row.created_at
    }));
    return res.json({success:true,merchants:merchantList,motoboys:motoboyList});
  } catch(error) {
    console.error('[CREATOR-DIRECTORY] load:',error.message);
    return res.status(500).json({success:false,error:'Não foi possível carregar os cadastros da plataforma.'});
  }
});
module.exports = router;
