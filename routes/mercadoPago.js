'use strict';

const express = require('express');
const crypto = require('crypto');
const axios = require('axios');
const mp = require('../services/mercadoPagoService');
const { requireMerchant } = require('./merchantAuth');
const orderEvents = require('../services/orderEvents');
const router = express.Router();
router.use(async (_req,res,next)=>{try{await mp.ensureSchema();next();}catch(error){console.error('[MERCADOPAGO] Schema:',error.message);res.status(503).json({success:false,error:'Banco de pagamentos indisponível.'});}});

router.get('/connect', requireMerchant, async (req,res) => {
  try {
    const c=mp.credentials();
    const state=crypto.randomBytes(32).toString('hex');
    const hash=crypto.createHash('sha256').update(state).digest('hex');
    const pkceEnabled=String(process.env.MERCADOPAGO_PKCE_ENABLED||'').toLowerCase()==='true';
    const pkce=pkceEnabled?mp.createPkce():null;
    const encryptedVerifier=pkce?mp.encryptValue(pkce.verifier):null;
    await mp.pool.query('DELETE FROM mercadopago_oauth_states WHERE expires_at<NOW()');
    await mp.pool.query(`INSERT INTO mercadopago_oauth_states
      (state_hash,store_id,expires_at,code_verifier_ciphertext,code_verifier_iv,code_verifier_tag)
      VALUES($1,$2,NOW()+INTERVAL '10 minutes',$3,$4,$5)`,
      [hash,req.merchant.storeId,encryptedVerifier?.data||null,encryptedVerifier?.iv||null,encryptedVerifier?.tag||null]);
    const url=new URL('https://auth.mercadopago.com/authorization');
    url.searchParams.set('client_id',c.clientId);
    url.searchParams.set('response_type','code');
    url.searchParams.set('platform_id','mp');
    url.searchParams.set('state',state);
    url.searchParams.set('redirect_uri',c.redirectUri);
    url.searchParams.set('scope','offline_access write read');
    if(pkce) {
      url.searchParams.set('code_challenge',pkce.challenge);
      url.searchParams.set('code_challenge_method','S256');
    }
    return res.redirect(url.toString());
  } catch(error) {
    console.error('[MERCADOPAGO] Início OAuth:',error.message);
    return res.status(503).send('Não foi possível iniciar a conexão Mercado Pago. Verifique a configuração do servidor.');
  }
});

router.get('/oauth/callback', async (req,res) => {
  const frontendBase=String(process.env.MERCADOPAGO_FRONTEND_URL||'https://delivery-day.netlify.app').trim().replace(/\/+$/,'');
  const dashboardUrl=frontendBase+'/merchant-dashboard.html';
  const fail=dashboardUrl+'?mercadopago=error#recebimentos-pagamentos';
  try {
    if(req.query.error) return res.redirect(fail);
    const code=String(req.query.code||'');
    const state=String(req.query.state||'');
    if(!code || !/^[a-f0-9]{64}$/i.test(state)) return res.redirect(fail);
    const hash=crypto.createHash('sha256').update(state).digest('hex');
    const saved=await mp.pool.query(`DELETE FROM mercadopago_oauth_states
      WHERE state_hash=$1 AND expires_at>NOW()
      RETURNING store_id,code_verifier_ciphertext,code_verifier_iv,code_verifier_tag`,[hash]);
    if(!saved.rowCount) return res.redirect(fail);
    const stateRow=saved.rows[0];
    const tokenRequest={grant_type:'authorization_code',code,state};
    if(stateRow.code_verifier_ciphertext) {
      tokenRequest.code_verifier=mp.decryptValue({ciphertext:stateRow.code_verifier_ciphertext,iv:stateRow.code_verifier_iv,tag:stateRow.code_verifier_tag});
    } else if(String(process.env.MERCADOPAGO_PKCE_ENABLED||'').toLowerCase()==='true') {
      throw new Error('PKCE estava habilitado, mas o verificador desta autorização não foi encontrado.');
    }
    const token=await mp.exchangeToken(tokenRequest);
    await mp.saveAccount(stateRow.store_id,token);
    return res.redirect(dashboardUrl+'?mercadopago=connected#recebimentos-pagamentos');
  } catch(error) {
    console.error('[MERCADOPAGO] Callback OAuth:',error.response?.data||error.message);
    return res.redirect(fail);
  }
});

router.get('/status', requireMerchant, async (req,res) => {
  try {
    const account=await mp.getAccount(req.merchant.storeId);
    res.set('Cache-Control','no-store');
    res.json({success:true,configured:Boolean(account),status:account?.status||'not_connected',
      connectedAt:account?.updated_at||null,provider:'mercadopago'});
  } catch(error) {
    console.error('[MERCADOPAGO] Status:',error.message);
    res.status(500).json({success:false,error:'Não foi possível consultar a conexão Mercado Pago.'});
  }
});

router.post('/webhook', async (req,res) => {
  try {
    const verified=mp.verifyWebhook(req);
    if(!verified.paymentId) return res.status(200).json({success:true,ignored:true});
    const seller=await mp.tokenForSeller(verified.sellerId);
    const payment=await mp.fetchPayment(verified.paymentId,seller.token);
    // Confere também o recebedor retornado pela API; não confia apenas no user_id da notificação.
    if (String(payment.collector_id || '') !== String(verified.sellerId)) {
      console.warn('[MERCADOPAGO-WEBHOOK] Recebedor do pagamento não corresponde à conta autorizada.');
      return res.status(200).json({success:true,ignored:true,reason:'seller_mismatch'});
    }
    const orderId=String(payment.external_reference||'');
    if(!orderId) return res.status(200).json({success:true,ignored:true});
    const tx=await mp.pool.query(
      `SELECT p.id,p.order_id,p.store_id,p.amount_cents,p.status,o.platform_fee_cents
       FROM cardapio_payment_transactions p JOIN cardapio_orders o ON o.id=p.order_id
       WHERE p.order_id=$1 AND p.store_id=$2 AND p.provider='mercadopago'`,
      [orderId,seller.storeId]
    );
    if(!tx.rowCount) return res.status(200).json({success:true,ignored:true});
    const row=tx.rows[0];
    const eventKey=String(verified.paymentId)+':'+String(payment.status||'unknown');
    const inserted=await mp.pool.query(
      'INSERT INTO mercadopago_webhook_events(event_key,payment_id,payload) VALUES($1,$2,$3::jsonb) ON CONFLICT(event_key) DO NOTHING RETURNING event_key',
      [eventKey,verified.paymentId,JSON.stringify(payment)]);
    if(!inserted.rowCount && row.status==='paid') return res.status(200).json({success:true,duplicate:true});
    const received=Math.round(Number(payment.transaction_amount)*100);
    if(payment.currency_id!=='BRL'||received!==Number(row.amount_cents)||String(payment.external_reference)!==String(row.order_id)) {
      await mp.pool.query("UPDATE cardapio_payment_transactions SET status='needs_review',provider_payload=$2::jsonb,updated_at=NOW() WHERE id=$1",[row.id,JSON.stringify(payment)]);
      await mp.pool.query("UPDATE cardapio_orders SET payment_status='needs_review',updated_at=NOW() WHERE id=$1 AND payment_status<>'paid'",[row.order_id]);
      return res.status(200).json({success:true,needsReview:true});
    }
    if(payment.status==='approved') {
      const client=await mp.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query("UPDATE cardapio_payment_transactions SET status='paid',provider_charge_id=$2,paid_at=COALESCE(paid_at,NOW()),provider_payload=$3::jsonb,updated_at=NOW() WHERE id=$1 AND status<>'paid'",
          [row.id,String(payment.id),JSON.stringify(payment)]);
        await client.query("UPDATE cardapio_orders SET payment_status='paid',updated_at=NOW() WHERE id=$1 AND payment_status<>'paid'",[row.order_id]);
        await client.query('COMMIT');
      } catch(error) { await client.query('ROLLBACK').catch(()=>{}); throw error; }
      finally { client.release(); }
      const order=await mp.pool.query(
        `SELECT id,store_id,order_type,customer_name,customer_phone,table_number,observations,
          subtotal_cents,total_cents,delivery_fee_cents,platform_fee_cents,delivery_data,status,payment_method,created_at
         FROM cardapio_orders WHERE id=$1`,[row.order_id]);
      const items=await mp.pool.query('SELECT product_id,product_name,quantity,unit_price_cents,sector FROM cardapio_order_items WHERE order_id=$1 ORDER BY id',[row.order_id]);
      if(order.rowCount) {
        const o=order.rows[0];
        orderEvents.emit('order.paid',{
          id:o.id,storeId:o.store_id,orderType:o.order_type,
          customer:{name:o.customer_name,fullName:o.customer_name,phone:o.customer_phone,tableNumber:o.table_number},
          table:o.order_type==='delivery'?'Delivery':o.order_type==='counter'?'Balcão':o.order_type==='totem'?'Totem':'Mesa '+o.table_number,
          observations:o.observations||'',subtotal:Number(o.subtotal_cents)/100,total:Number(o.total_cents)/100,
          deliveryFee:Number(o.delivery_fee_cents||0)/100,platformFee:Number(o.platform_fee_cents||0)/100,
          financial:{systemFee:Number(o.platform_fee_cents||0)/100,customerAmount:(Number(o.subtotal_cents)+Number(o.delivery_fee_cents||0))/100},
          deliveryDetails:o.delivery_data||null,status:o.status,paymentStatus:'paid',paymentMethod:o.payment_method,timestamp:o.created_at,
          items:items.rows.map(i=>({id:String(i.product_id),name:i.product_name,quantity:Number(i.quantity),price:Number(i.unit_price_cents)/100,sector:i.sector}))
        });
      }
    } else {
      const status=payment.status==='rejected'||payment.status==='cancelled'?'failed':payment.status==='refunded'?'refunded':'active';
      await mp.pool.query('UPDATE cardapio_payment_transactions SET status=$2,provider_charge_id=$3,provider_payload=$4::jsonb,updated_at=NOW() WHERE id=$1 AND status<>\'paid\'',
        [row.id,status,String(payment.id),JSON.stringify(payment)]);
      await mp.pool.query('UPDATE cardapio_orders SET payment_status=$2,updated_at=NOW() WHERE id=$1 AND payment_status<>\'paid\'',
        [row.order_id,status==='failed'?'failed':status==='refunded'?'refunded':'pending']);
    }
    return res.status(200).json({success:true});
  } catch(error) {
    console.error('[MERCADOPAGO-WEBHOOK] Notificação não processada:',error.response?.data||error.message);
    return res.status(401).json({success:false,error:'Webhook não validado ou não processado.'});
  }
});

module.exports=router;
