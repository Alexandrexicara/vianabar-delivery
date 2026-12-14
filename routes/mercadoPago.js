'use strict';

const express = require('express');
const mp = require('../services/mercadoPagoService');
const { requireMerchant } = require('./merchantAuth');
const orderEvents = require('../services/orderEvents');
const tableAccountService = require('../services/tableAccountService');
const router = express.Router();

router.use(async (_req, res, next) => {
  try { await mp.ensureSchema(); next(); }
  catch (error) {
    console.error('[MERCADOPAGO] Schema:', error.message);
    res.status(503).json({ success: false, error: 'Banco de pagamentos indisponível.' });
  }
});

router.post('/credentials', requireMerchant, async (req, res) => {
  try {
    const publicKey = String(req.body?.publicKey || '').trim();
    const accessToken = String(req.body?.accessToken || '').trim();
    const webhookSecret = String(req.body?.webhookSecret || '').trim();
    if (!publicKey || !accessToken || !webhookSecret) {
      return res.status(400).json({ success: false, error: 'Informe a Public Key, o Access Token e a chave secreta de Webhooks da própria aplicação Mercado Pago.' });
    }
    const account = await mp.verifyAndSaveCredentials(req.merchant.storeId, publicKey, accessToken, webhookSecret);
    res.set('Cache-Control', 'no-store');
    return res.json({
      success: true,
      configured: true,
      account: { userId: account.userId, nickname: account.nickname || null }
    });
  } catch (error) {
    const status = error.response?.status === 401 || error.response?.status === 403 ? 400 : 422;
    console.error('[MERCADOPAGO] Credenciais recusadas:', error.response?.data?.message || error.message);
    return res.status(status).json({
      success: false,
      error: error.response?.status === 401 || error.response?.status === 403
        ? 'Access Token recusado pelo Mercado Pago. Confira se copiou a credencial da conta correta.'
        : String(error.message || 'Não foi possível validar as credenciais.')
    });
  }
});

router.get('/status', requireMerchant, async (req, res) => {
  try {
    const account = await mp.getAccount(req.merchant.storeId);
    res.set('Cache-Control', 'no-store');
    res.json({
      success: true,
      configured: Boolean(account),
      status: account?.status || 'not_connected',
      connectedAt: account?.updated_at || null,
      publicKeyConfigured: Boolean(account?.public_key),
      webhookSecretConfigured: Boolean(account?.webhook_secret_ciphertext),
      providerUserId: account?.provider_user_id || null,
      provider: 'mercadopago'
    });
  } catch (error) {
    console.error('[MERCADOPAGO] Status:', error.message);
    res.status(500).json({ success: false, error: 'Não foi possível consultar as credenciais Mercado Pago.' });
  }
});

router.post('/webhook', async (req, res) => {
  try {
    const eventType = String(req.body?.type || req.query.type || '').toLowerCase();
    if (eventType && eventType !== 'payment') return res.status(200).json({ success: true, ignored: true });
    const paymentId = String(req.query['data.id'] || req.body?.data?.id || '').trim();
    const sellerId = String(req.body?.user_id || req.query.user_id || '').trim();
    if (!paymentId || !sellerId) return res.status(200).json({ success: true, ignored: true });
    // A notificação é tratada como aviso: a confirmação vem da consulta autenticada à API do Mercado Pago.
    const sellerAccounts = await mp.tokensForSeller(sellerId);
    const seller = sellerAccounts.find(account => mp.verifyWebhookSignature(req, account.webhookSecret));
    if (!seller) {
      console.warn('[MERCADOPAGO-WEBHOOK] Assinatura do comerciante inválida.');
      return res.status(401).json({ success: false, error: 'Assinatura do webhook inválida.' });
    }
    const payment = await mp.fetchPayment(paymentId, seller.token);
    if (String(payment.collector_id || '') !== sellerId) {
      console.warn('[MERCADOPAGO-WEBHOOK] Recebedor não corresponde à conta cadastrada.');
      return res.status(200).json({ success: true, ignored: true });
    }
    const orderId = String(payment.external_reference || '');
    if (!orderId) return res.status(200).json({ success: true, ignored: true });

    const tx = await mp.pool.query(
      `SELECT p.id,p.order_id,p.store_id,p.amount_cents,p.status,p.correlation_id,o.delivery_data,o.table_number
       FROM cardapio_payment_transactions p
       JOIN cardapio_orders o ON o.id=p.order_id
       JOIN mercadopago_merchant_accounts a ON a.store_id=p.store_id
         AND a.provider_user_id=$2 AND a.status='active'
       WHERE p.correlation_id=$1 AND p.provider='mercadopago'`,
      [orderId, sellerId]
    );
    if (!tx.rowCount) return res.status(200).json({ success: true, ignored: true });
    const row = tx.rows[0];
    const tableMeta = tableAccountService.accountMeta(row.delivery_data);
    const accountPaymentMethod = tableMeta && ['pix','card'].includes(row.delivery_data?.tableAccountPaymentMethod)
      ? row.delivery_data.tableAccountPaymentMethod : 'pix';
    const eventKey = String(payment.id) + ':' + String(payment.status || 'unknown');
    await mp.pool.query(
      `INSERT INTO mercadopago_webhook_events(event_key,payment_id,payload)
       VALUES($1,$2,$3::jsonb) ON CONFLICT(event_key) DO NOTHING RETURNING event_key`,
      [eventKey, paymentId, JSON.stringify(payment)]
    );
    if (row.status === 'paid') return res.status(200).json({ success: true, duplicate: true });

    const received = Math.round(Number(payment.transaction_amount) * 100);
    if (payment.currency_id !== 'BRL' || received !== Number(row.amount_cents) ||
        String(payment.external_reference) !== String(row.correlation_id)) {
      await mp.pool.query(
        `UPDATE cardapio_payment_transactions SET status='needs_review',provider_payload=$2::jsonb,updated_at=NOW() WHERE id=$1`,
        [row.id, JSON.stringify(payment)]
      );
      await mp.pool.query(
        `UPDATE cardapio_orders SET payment_status='needs_review',updated_at=NOW() WHERE id=$1 AND payment_status<>'paid'`,
        [row.order_id]
      );
      return res.status(200).json({ success: true, needsReview: true });
    }

    if (payment.status === 'approved') {
      if (row.delivery_data?.tableAccount === true && !tableMeta) {
        await mp.pool.query("UPDATE cardapio_payment_transactions SET status='needs_review',provider_payload=$2::jsonb,updated_at=NOW() WHERE id=$1",[row.id,JSON.stringify(payment)]);
        await mp.pool.query("UPDATE cardapio_orders SET payment_status='needs_review',updated_at=NOW() WHERE id=$1 AND payment_status<>'paid'",[row.order_id]);
        orderEvents.emit('order.paymentReview',{id:row.order_id,storeId:row.store_id,tableAccount:true});
        return res.status(200).json({success:true,needsReview:true});
      }
      let shouldEmitPaid = false;
      const client = await mp.pool.connect();
      try {
        await client.query('BEGIN');
        const locked = await client.query(
          `SELECT status FROM cardapio_payment_transactions WHERE id=$1 FOR UPDATE`,
          [row.id]
        );
        if (locked.rows[0]?.status !== 'paid') {
          shouldEmitPaid = true;
          await client.query(
            `UPDATE cardapio_payment_transactions
             SET status='paid',provider_charge_id=$2,paid_at=COALESCE(paid_at,NOW()),provider_payload=$3::jsonb,updated_at=NOW()
             WHERE id=$1 AND status<>'paid'`,
            [row.id, String(payment.id), JSON.stringify(payment)]
          );
          const account = await tableAccountService.settle(client,row,tableMeta ? accountPaymentMethod : 'pix');
          if (!account) await client.query(
            `UPDATE cardapio_orders SET payment_status='paid',updated_at=NOW()
             WHERE id=$1 AND payment_status<>'paid'`, [row.order_id]
          );
        }
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally { client.release(); }

      if (shouldEmitPaid) {
      const order = await mp.pool.query(
        `SELECT id,store_id,order_type,customer_name,customer_phone,table_number,observations,
          subtotal_cents,total_cents,delivery_fee_cents,platform_fee_cents,delivery_data,status,payment_method,created_at
         FROM cardapio_orders WHERE id=$1`,
        [row.order_id]
      );
      const items = await mp.pool.query(
        `SELECT product_id,product_name,quantity,unit_price_cents,sector
         FROM cardapio_order_items WHERE order_id=$1 ORDER BY id`,
        [row.order_id]
      );
      if (order.rowCount) {
        const o = order.rows[0];
        orderEvents.emit('order.paid', {
          id: o.id, storeId: o.store_id, orderType: o.order_type,
          customer: { name: o.customer_name, fullName: o.customer_name, phone: o.customer_phone, tableNumber: o.table_number },
          table: o.order_type === 'delivery' ? 'Delivery' : o.order_type === 'counter' ? 'Balcão' : o.order_type === 'totem' ? 'Totem' : 'Mesa ' + o.table_number,
          observations: o.observations || '', subtotal: Number(o.subtotal_cents) / 100,
          total: Number(o.total_cents) / 100, deliveryFee: Number(o.delivery_fee_cents || 0) / 100,
          platformFee: Number(o.platform_fee_cents || 0) / 100,
          financial: { systemFee: Number(o.platform_fee_cents || 0) / 100, customerAmount: (Number(o.subtotal_cents) + Number(o.delivery_fee_cents || 0)) / 100 },
          deliveryDetails: o.delivery_data || null, status: o.status, paymentStatus: 'paid',
          paymentMethod: o.payment_method, timestamp: o.created_at,
          tableAccount: Boolean(tableMeta),
          items: items.rows.map(i => ({
            id: String(i.product_id), name: i.product_name, quantity: Number(i.quantity),
            price: Number(i.unit_price_cents) / 100, sector: i.sector
          }))
        });
        if (tableMeta) {
          const settled = await mp.pool.query(
            `SELECT id,subtotal_cents,total_cents,platform_fee_cents FROM cardapio_orders WHERE id=ANY($1::varchar[]) AND store_id=$2`,
            [tableMeta.ids,o.store_id]
          );
          orderEvents.emit('order.tableAccountSettled',{storeId:o.store_id,tableNumber:o.table_number,paymentMethod:accountPaymentMethod,orders:settled.rows});
        }
      }
      }
    } else {
      const status = payment.status === 'rejected' || payment.status === 'cancelled' ? 'failed'
        : payment.status === 'refunded' ? 'refunded' : 'active';
      await mp.pool.query(
        `UPDATE cardapio_payment_transactions
         SET status=$2,provider_charge_id=$3,provider_payload=$4::jsonb,updated_at=NOW()
         WHERE id=$1 AND status<>'paid'`,
        [row.id, status, String(payment.id), JSON.stringify(payment)]
      );
      const account = tableAccountService.accountMeta(row.delivery_data);
      if (account && status === 'failed') {
        const client = await mp.pool.connect();
        try { await client.query('BEGIN'); await tableAccountService.release(client,row); await client.query('COMMIT'); }
        catch(error) { await client.query('ROLLBACK').catch(()=>{}); throw error; }
        finally { client.release(); }
        orderEvents.emit('order.expired',{id:row.order_id,storeId:row.store_id,tableAccount:true});
      } else if (!account) {
        await mp.pool.query(
          `UPDATE cardapio_orders SET payment_status=$2,updated_at=NOW()
           WHERE id=$1 AND payment_status<>'paid'`,
          [row.order_id, status === 'failed' ? 'failed' : status === 'refunded' ? 'refunded' : 'pending']
        );
      }
    }
    return res.status(200).json({ success: true });
  } catch (error) {
    console.error('[MERCADOPAGO-WEBHOOK] Notificação não processada:', error.response?.data || error.message);
    return res.status(500).json({ success: false, retry: true });
  }
});

module.exports = router;
