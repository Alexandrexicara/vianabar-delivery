'use strict';

const express = require('express');
const crypto = require('crypto');
const woovi = require('../services/wooviService');
const mercadoPago = require('../services/mercadoPagoService');
const orderEvents = require('../services/orderEvents');
const { requireMerchant } = require('./merchantAuth');

const router = express.Router();
const pool = woovi.pool;

function cleanStoreId(value) {
  const id = String(value || '').trim();
  return /^[a-zA-Z0-9_-]{1,120}$/.test(id) ? id : null;
}
function cleanText(value, max = 160) {
  return String(value || '').replace(/[<>\u0000-\u001f]/g, '').trim().slice(0, max);
}
function cents(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return 0;
  return Math.round(number * 100);
}
async function deliveryAvailability(pool, storeId) {
  const result = await pool.query("SELECT settings FROM merchant_settings WHERE store_id=$1", [storeId]);
  const settings = result.rows[0]?.settings || {};
  if (typeof settings.deliveryEnabled !== 'boolean' && !settings.deliveryOpeningTime && !settings.deliveryClosingTime) return {open:true};
  if (settings.deliveryEnabled === false) return {open:false,reason:'O Delivery está fechado manualmente pelo estabelecimento.'};
  const parts = new Intl.DateTimeFormat('en-GB',{timeZone:'America/Sao_Paulo',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date());
  const now = Number(parts.find(p=>p.type==='hour')?.value||0)*60 + Number(parts.find(p=>p.type==='minute')?.value||0);
  const minutes = value => { const [h,m]=String(value).split(':').map(Number); return h*60+m; };
  const start=minutes(settings.deliveryOpeningTime || '00:00'), end=minutes(settings.deliveryClosingTime || '23:59');
  const open = start <= end ? now >= start && now <= end : now >= start || now <= end;
  return open ? {open:true} : {open:false,reason:'Delivery fechado. Horário de atendimento: '+(settings.deliveryOpeningTime||'00:00')+' às '+(settings.deliveryClosingTime||'23:59')+'.'};
}

function sectorFor(value) {
  const sector = String(value || '').toLowerCase();
  return sector.includes('balc') || sector.includes('counter') ? 'counter' : 'kitchen';
}

router.post('/', async (req, res) => {
  const storeId = cleanStoreId(req.body?.storeId);
  const customer = req.body?.customer || {};
  const rawItems = req.body?.items;
  const paymentMethod = String(req.body?.paymentMethod || '').toLowerCase();
  if (!storeId) return res.status(400).json({ success: false, error: 'Estabelecimento inválido.' });
  if (!['pix','cash','card'].includes(paymentMethod)) {
    return res.status(400).json({ success: false, error: 'Escolha PIX, dinheiro ou cartão.' });
  }
  if (!Array.isArray(rawItems) || rawItems.length < 1 || rawItems.length > 60) {
    return res.status(400).json({ success: false, error: 'O carrinho está vazio ou contém itens demais.' });
  }
  const customerName = cleanText(customer.fullName || customer.name, 160);
  const customerPhone = cleanText(customer.phone || customer.telephone, 40);
  const orderType = ['table','totem','delivery','counter'].includes(String(req.body?.orderType || '').toLowerCase()) ? String(req.body.orderType).toLowerCase() : 'table';
  const tableAccount = orderType === 'table' && req.body?.tableAccount === true;
  if (req.body?.tableAccount === true && orderType !== 'table') {
    return res.status(400).json({ success:false, error:'A opção de conta aberta só pode ser usada em pedidos de mesa.' });
  }
  const tableNumber = cleanText(customer.tableNumber || req.body?.tableNumber || (orderType === 'delivery' ? 'Delivery' : ''), 40);
  const deliveryFeeCents = orderType === 'delivery' ? Math.max(0, Math.min(100000, Math.round(Number(req.body?.deliveryFeeCents) || 0))) : 0;
  const deliveryDetails = orderType === 'delivery' && req.body?.deliveryDetails && typeof req.body.deliveryDetails === 'object' ? req.body.deliveryDetails : null;
  if (!customerName || (!tableNumber && orderType !== 'delivery')) return res.status(400).json({ success:false, error:'Informe o nome do cliente e a mesa ou endereço de entrega.' });
  if (orderType === 'delivery' && (!deliveryDetails || (!deliveryDetails.address && deliveryDetails.type !== 'retirada'))) return res.status(400).json({ success:false, error:'Informe o endereço de entrega antes de gerar o Pix.' });

  const quantities = new Map();
  for (const item of rawItems) {
    const productId = String(item?.id ?? item?.productId ?? '').trim();
    const quantity = Number(item?.quantity);
    if (!productId || !Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
      return res.status(400).json({ success: false, error: 'Há um produto ou quantidade inválida no carrinho.' });
    }
    quantities.set(productId, (quantities.get(productId) || 0) + quantity);
  }
  if (Array.from(quantities.values()).some(q => q > 99)) {
    return res.status(400).json({ success: false, error: 'Quantidade total de um produto excede o limite.' });
  }

  if (orderType === 'delivery') {
    try {
      const availability = await deliveryAvailability(pool, storeId);
      if (!availability.open) return res.status(409).json({success:false,code:'DELIVERY_CLOSED',error:availability.reason});
    } catch (error) {
      console.error('[CARDAPIO-ORDERS] Não foi possível validar horário do Delivery:',error.message);
      return res.status(503).json({success:false,error:'Não foi possível confirmar se o Delivery está aberto. Tente novamente.'});
    }
  }

  const client = await pool.connect();
  let order;
  let orderId = null;
  let selectedPaymentProvider = null;
  const isOnlinePayment = ['pix', 'card'].includes(paymentMethod);
  try {
    const ids = Array.from(quantities.keys());
    const products = await client.query(
      `SELECT id,store_id,name,price,sector,is_active FROM menu_products
       WHERE store_id=$1 AND id=ANY($2::text[]) AND is_active=TRUE`,
      [storeId, ids]
    );
    if (products.rowCount !== ids.length) {
      return res.status(409).json({ success: false, error: 'Um ou mais produtos não estão mais disponíveis neste cardápio. Atualize a página.' });
    }
    const items = products.rows.map(product => {
      const quantity = quantities.get(String(product.id));
      const unitPriceCents = cents(product.price);
      return {
        id: String(product.id), name: String(product.name),
        price: unitPriceCents / 100, quantity,
        sector: sectorFor(product.sector),
        unitPriceCents, totalCents: unitPriceCents * quantity
      };
    });
    const subtotalCents = items.reduce((sum, item) => sum + item.totalCents, 0);
    const feeResult = await client.query("SELECT fee_cents FROM platform_order_fee_settings WHERE setting_id='default'");
    const configuredPlatformFeeCents = feeResult.rowCount ? Math.max(0, Number(feeResult.rows[0].fee_cents) || 0) : 0;
    // Em mesa, cada envio é apenas uma comanda. A taxa entra uma única vez no fechamento agregado.
    const platformFeeCents = tableAccount ? 0 : configuredPlatformFeeCents;
    const totalCents = subtotalCents + deliveryFeeCents + platformFeeCents;
    if (totalCents <= 0) return res.status(400).json({ success: false, error: 'O total do pedido precisa ser maior que zero.' });
    orderId = crypto.randomUUID();
    const paymentStatus = isOnlinePayment ? 'pending' : 'awaiting_in_person';
    const addressText = deliveryDetails?.address ? 'Endereço: ' + cleanText(deliveryDetails.address, 700) : '';
    const referenceText = deliveryDetails?.reference ? ' | Referência: ' + cleanText(deliveryDetails.reference, 300) : '';
    order = {
      id: orderId, storeId, customer: { name: customerName, fullName: customerName, phone: customerPhone, tableNumber },
      items: items.map(({ id, name, price, quantity, sector }) => ({ id, name, price, quantity, sector })),
      observations: [cleanText(req.body?.observations, 700), addressText + referenceText].filter(Boolean).join(' | '),
      subtotal: subtotalCents / 100, deliveryFee: deliveryFeeCents / 100, platformFee: platformFeeCents / 100, total: totalCents / 100,
      financial: { systemFee: platformFeeCents / 100, customerAmount: (subtotalCents + deliveryFeeCents) / 100 },
      deliveryDetails, table: orderType === 'totem' ? 'Totem' : orderType === 'counter' ? 'Balcão' : orderType === 'delivery' ? 'Delivery' : 'Mesa ' + tableNumber,
      orderType, tableAccount, status: 'pending', paymentStatus,
      paymentMethod, timestamp: new Date().toISOString()
    };

    if (isOnlinePayment) {
      const providerConfig = await client.query(
        "SELECT settings->>'paymentProvider' AS provider FROM merchant_settings WHERE store_id=$1",
        [storeId]
      );
      selectedPaymentProvider = providerConfig.rows[0]?.provider || null;
      // Lojas cadastradas com Mercado Pago podem ter sido criadas antes de
      // paymentProvider ser persistido. Nesse caso, a conta MP vinculada à
      // própria loja é a fonte de verdade; Woovi continua sendo fallback.
      if (!selectedPaymentProvider) {
        const mercadoPagoAccount = await mercadoPago.getAccount(storeId);
        selectedPaymentProvider = mercadoPagoAccount ? 'mercadopago' : 'woovi';
      }
      if (!['woovi','mercadopago'].includes(selectedPaymentProvider)) {
        return res.status(409).json({ success:false, code:'PAYMENT_PROVIDER_UNSUPPORTED', provider:selectedPaymentProvider, error:'O meio de pagamento deste estabelecimento ainda não está disponível.' });
      }
      if (selectedPaymentProvider === 'mercadopago') {
        const account = await mercadoPago.getAccount(storeId);
        if (!account) return res.status(409).json({success:false,code:'MERCHANT_PAYMENT_NOT_CONFIGURED',provider:'mercadopago',error:'Este comerciante ainda não conectou sua conta Mercado Pago. Nenhuma cobrança foi criada.'});
      } else {
        if (paymentMethod === 'card') {
          return res.status(409).json({success:false,code:'CARD_PROVIDER_UNSUPPORTED',provider:'woovi',error:'O pagamento online por cartão requer o Mercado Pago. Selecione Mercado Pago no painel desta loja.'});
        }
        const account = await woovi.getMerchantAccount(storeId);
        if (!account || account.status !== 'active' || !account.webhook_registered) {
          return res.status(409).json({ success:false, code:'MERCHANT_PAYMENT_NOT_CONFIGURED', provider:'woovi', error:'Este comerciante ainda não cadastrou e ativou as credenciais de pagamento da Ovi. Nenhuma cobrança foi criada e nenhum pagamento foi confirmado.' });
        }
      }
    }

    await client.query('BEGIN');
    if (tableAccount) {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))', [storeId, tableNumber]);
      const pendingBill = await client.query(
        `SELECT 1 FROM cardapio_orders WHERE store_id=$1 AND order_type='table' AND table_number=$2
           AND delivery_data->>'tableAccountPaymentPending'='true' AND payment_status='awaiting_in_person' LIMIT 1`,
        [storeId,tableNumber]
      );
      if (pendingBill.rowCount) {
        await client.query('ROLLBACK');
        return res.status(409).json({success:false,error:'Há um Pix da conta da mesa aguardando confirmação. Aguarde o resultado antes de enviar outra comanda.'});
      }
    }
    await client.query(
      `INSERT INTO cardapio_orders
       (id,store_id,customer_name,customer_phone,table_number,observations,subtotal_cents,total_cents,status,payment_method,payment_status,provider,order_type,delivery_fee_cents,platform_fee_cents,delivery_data)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,'pending',$9,$10,$11,$12,$13,$14,$15::jsonb)`,
      [orderId,storeId,customerName,customerPhone,tableNumber,order.observations,subtotalCents,totalCents,paymentMethod,paymentStatus,isOnlinePayment ? selectedPaymentProvider : null,orderType,deliveryFeeCents,platformFeeCents,JSON.stringify(tableAccount ? {tableAccount:true} : deliveryDetails || {})]
    );
    for (const item of items) {
      await client.query(
        `INSERT INTO cardapio_order_items(order_id,product_id,product_name,quantity,unit_price_cents,total_cents,sector)
         VALUES($1,$2,$3,$4,$5,$6,$7)`,
        [orderId,item.id,item.name,item.quantity,item.unitPriceCents,item.totalCents,item.sector]
      );
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[CARDAPIO-ORDERS] Falha ao gravar pedido:', error.message);
    return res.status(500).json({ success: false, error: 'Não foi possível registrar o pedido. Nenhuma cobrança foi confirmada.' });
  } finally {
    client.release();
  }

  let payment = null;
  if (isOnlinePayment) {
    const amountCents = Math.round(order.total * 100);
    try {
      await pool.query(
        `INSERT INTO cardapio_payment_transactions
         (order_id,store_id,provider,correlation_id,amount_cents,status)
         VALUES($1,$2,$3,$1,$4,'pending')`,
        [orderId,storeId,selectedPaymentProvider,amountCents]
      );
      if (selectedPaymentProvider === 'mercadopago') {
        const checkout = paymentMethod === 'pix'
          ? await mercadoPago.createPixPayment({
              storeId, orderId, amountCents,
              description: 'Pedido ' + orderId + ' - ' + customerName,
              payer: { email: customer.email, name: customerName }
            })
          : await mercadoPago.createPreference({
              storeId, orderId, amountCents,
              description: 'Pedido ' + orderId + ' - ' + customerName
            });
        await pool.query(
          `UPDATE cardapio_payment_transactions
           SET provider_charge_id=$2,status='active',br_code=$3,qr_code_image=$4,
               payment_link_url=$5,provider_payload=$6::jsonb,updated_at=NOW()
           WHERE order_id=$1`,
          [orderId,checkout.providerChargeId || checkout.preferenceId,checkout.brCode || null,checkout.qrCodeImage || null,
            checkout.paymentLinkUrl,JSON.stringify(checkout.payload)]
        );
        payment = {
          provider:'mercadopago',method:paymentMethod,status:'pending',brCode:checkout.brCode || null,
          qrCodeImage:checkout.qrCodeImage || null,paymentLinkUrl:checkout.paymentLinkUrl,
          expiresAt:checkout.expiresAt,amount:order.total
        };
      } else {
        const charge = await woovi.createCharge({
          storeId, orderId, amountCents,
          comment: 'Pedido da mesa ' + tableNumber
        });
        await pool.query(
          `UPDATE cardapio_payment_transactions
           SET provider_charge_id=$2,status='active',br_code=$3,qr_code_image=$4,
               payment_link_url=$5,provider_payload=$6::jsonb,updated_at=NOW()
           WHERE order_id=$1`,
          [orderId,charge.providerChargeId,charge.brCode,charge.qrCodeImage,
            charge.paymentLinkUrl,JSON.stringify(charge.payload)]
        );
        payment = {
          provider: 'woovi', status: charge.status, brCode: charge.brCode,
          qrCodeImage: charge.qrCodeImage, paymentLinkUrl: charge.paymentLinkUrl,
          expiresAt: charge.expiresAt, amount: order.total
        };
      }
    } catch (error) {
      await pool.query(
        `UPDATE cardapio_orders SET payment_status='failed',updated_at=NOW() WHERE id=$1`,
        [orderId]
      );
      await pool.query(
        `UPDATE cardapio_payment_transactions SET status='failed',updated_at=NOW() WHERE order_id=$1 AND status<>'paid'`,
        [orderId]
      ).catch(() => {});
      console.error('[CARDAPIO-ORDERS] Falha ao criar cobrança:', error.message);
      const providerMessage = String(error.message || '').startsWith('Mercado Pago ')
        ? String(error.message).slice(0, 1200)
        : 'O Mercado Pago não aceitou a solicitação de cobrança. Verifique o tipo de credencial e a configuração da aplicação.';
      return res.status(502).json({ success: false, orderId, error: providerMessage + ' Nenhum pagamento foi confirmado.' });
    }
  }

  orderEvents.emit('order.created', { order, notifyKitchen: tableAccount });
  return res.status(201).json({ success: true, order, payment });
});

// Retorna a conta aberta da mesa, com a taxa configurada somada apenas uma vez.
router.get('/table-bill', requireMerchant, async (req, res) => {
  const tableNumber = cleanText(req.query?.tableNumber, 40);
  if (!tableNumber) return res.status(400).json({success:false,error:'Informe a mesa.'});
  try {
    const [ordersResult, feeResult] = await Promise.all([
      pool.query(
        `SELECT id,subtotal_cents,delivery_data FROM cardapio_orders
         WHERE store_id=$1 AND order_type='table' AND table_number=$2
           AND delivery_data->>'tableAccount'='true' AND payment_status='awaiting_in_person'
         ORDER BY created_at,id`,
        [req.merchant.storeId, tableNumber]
      ),
      pool.query("SELECT fee_cents FROM platform_order_fee_settings WHERE setting_id='default'")
    ]);
    const subtotalCents = ordersResult.rows.reduce((sum,row)=>sum+Number(row.subtotal_cents||0),0);
    const platformFeeCents = ordersResult.rowCount ? Math.max(0,Number(feeResult.rows[0]?.fee_cents)||0) : 0;
    res.set('Cache-Control','no-store');
    return res.json({success:true,account:{tableNumber,orderCount:ordersResult.rowCount,orderIds:ordersResult.rows.map(row=>row.id),subtotal:subtotalCents/100,platformFee:platformFeeCents/100,total:(subtotalCents+platformFeeCents)/100,paymentPending:ordersResult.rows.some(row=>row.delivery_data?.tableAccountPaymentPending===true)}});
  } catch (error) {
    console.error('[CARDAPIO-ORDERS] Prévia da conta da mesa:',error.message);
    return res.status(500).json({success:false,error:'Não foi possível calcular a conta da mesa.'});
  }
});

// Cria uma única cobrança online pelo total acumulado da mesa, com a taxa fixa aplicada uma vez.
router.post('/table-bill/checkout', async (req, res) => {
  const storeId = cleanStoreId(req.body?.storeId);
  const tableNumber = cleanText(req.body?.tableNumber || req.body?.customer?.tableNumber,40);
  const requesterName = cleanText(req.body?.customer?.fullName || req.body?.customer?.name,160).toLowerCase();
  const requesterPhone = String(req.body?.customer?.phone || req.body?.customer?.telephone || '').replace(/\D/g,'');
  const paymentMethod = String(req.body?.paymentMethod || 'pix').toLowerCase();
  if (!storeId || !tableNumber) return res.status(400).json({success:false,error:'Estabelecimento ou mesa inválidos.'});
  if (!['pix','card'].includes(paymentMethod)) return res.status(400).json({success:false,error:'Escolha Pix ou cartão para pagar online.'});
  const client = await pool.connect();
  let account, provider, correlationId, firstOrderId, chargeCreated = false;
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))',[storeId,tableNumber]);
    const open = await client.query(
      `SELECT id,subtotal_cents,customer_name,customer_phone,delivery_data FROM cardapio_orders
       WHERE store_id=$1 AND order_type='table' AND table_number=$2
         AND delivery_data->>'tableAccount'='true' AND payment_status='awaiting_in_person'
       ORDER BY created_at,id FOR UPDATE`,[storeId,tableNumber]
    );
    if (!open.rowCount) { await client.query('ROLLBACK'); return res.status(409).json({success:false,error:'Não há comandas abertas nesta mesa para pagar.'}); }
    const isTableCustomer = open.rows.some(row => String(row.customer_name||'').trim().toLowerCase()===requesterName && String(row.customer_phone||'').replace(/\D/g,'')===requesterPhone && requesterName && requesterPhone);
    if (!isTableCustomer) { await client.query('ROLLBACK'); return res.status(403).json({success:false,error:'O nome e telefone informados não correspondem a uma comanda aberta nesta mesa.'}); }
    if (open.rows.some(row=>row.delivery_data?.tableAccountPaymentPending===true)) {
      await client.query('ROLLBACK'); return res.status(409).json({success:false,error:'Já existe uma cobrança online pendente para esta mesa.'});
    }
    account = open.rows;
    firstOrderId = String(account[0].id);
    const subtotalCents = account.reduce((sum,row)=>sum+Number(row.subtotal_cents||0),0);
    const feeResult = await client.query("SELECT fee_cents FROM platform_order_fee_settings WHERE setting_id='default'");
    const feeCents = feeResult.rowCount ? Math.max(0,Number(feeResult.rows[0].fee_cents)||0) : 0;
    const amountCents = subtotalCents + feeCents;
    if (!Number.isSafeInteger(amountCents) || amountCents <= 0) { await client.query('ROLLBACK'); return res.status(400).json({success:false,error:'O total da conta é inválido.'}); }
    const settings = await client.query("SELECT settings->>'paymentProvider' AS provider FROM merchant_settings WHERE store_id=$1",[storeId]);
    provider = paymentMethod === 'card' ? 'mercadopago' : (settings.rows[0]?.provider || null);
    if (!provider && paymentMethod === 'pix') provider = await mercadoPago.getAccount(storeId) ? 'mercadopago' : 'woovi';
    if (!['woovi','mercadopago'].includes(provider)) { await client.query('ROLLBACK'); return res.status(409).json({success:false,error:'O meio de pagamento não está disponível para este estabelecimento.'}); }
    if (provider === 'mercadopago') {
      if (!(await mercadoPago.getAccount(storeId))) { await client.query('ROLLBACK'); return res.status(409).json({success:false,error:'A conta Mercado Pago do estabelecimento não está conectada.'}); }
    } else {
      if (paymentMethod !== 'pix') { await client.query('ROLLBACK'); return res.status(409).json({success:false,error:'O pagamento com cartão online exige que o estabelecimento conecte o Mercado Pago.'}); }
      const wooviAccount = await woovi.getMerchantAccount(storeId);
      if (!wooviAccount || wooviAccount.status !== 'active' || !wooviAccount.webhook_registered) { await client.query('ROLLBACK'); return res.status(409).json({success:false,error:'A conta Pix do estabelecimento não está conectada.'}); }
    }
    correlationId = crypto.randomUUID();
    const ids = account.map(row=>String(row.id));
    await client.query(
      `UPDATE cardapio_orders SET delivery_data=COALESCE(delivery_data,'{}'::jsonb)||$3::jsonb,updated_at=NOW()
       WHERE id=ANY($1::varchar[]) AND store_id=$2`,
      [ids,storeId,JSON.stringify({tableAccountPaymentPending:true,tableAccountOrderIds:ids,tableAccountFeeCents:feeCents,tableAccountSubtotalCents:subtotalCents,tableAccountTotalCents:amountCents,tableAccountCorrelationId:correlationId,tableAccountPaymentMethod:paymentMethod})]
    );
    const tx = await client.query(
      `INSERT INTO cardapio_payment_transactions(order_id,store_id,provider,correlation_id,amount_cents,status)
       VALUES($1,$2,$3,$4,$5,'pending')
       ON CONFLICT(order_id) DO UPDATE SET provider=EXCLUDED.provider,correlation_id=EXCLUDED.correlation_id,
         amount_cents=EXCLUDED.amount_cents,status='pending',provider_charge_id=NULL,br_code=NULL,qr_code_image=NULL,
         payment_link_url=NULL,provider_payload=NULL,paid_at=NULL,updated_at=NOW()
       WHERE cardapio_payment_transactions.status IN ('expired','failed','needs_review') RETURNING id`,
      [firstOrderId,storeId,provider,correlationId,amountCents]
    );
    if (!tx.rowCount) { await client.query('ROLLBACK'); return res.status(409).json({success:false,error:'Já existe uma cobrança ativa para essa comanda. Não pague novamente.'}); }
    await client.query('COMMIT');
    const customerName = cleanText(req.body?.customer?.fullName || req.body?.customer?.name || account[0].customer_name || 'Cliente',120);
    const checkout = provider === 'mercadopago'
      ? paymentMethod === 'pix'
        ? await mercadoPago.createPixPayment({storeId,orderId:correlationId,amountCents,description:`Conta mesa ${tableNumber} - ${customerName}`,payer:{name:customerName,email:req.body?.customer?.email}})
        : await mercadoPago.createPreference({storeId,orderId:correlationId,amountCents,description:`Conta mesa ${tableNumber} - ${customerName}`,paymentMethod:'card'})
      : await woovi.createCharge({storeId,orderId:correlationId,amountCents,comment:`Conta mesa ${tableNumber}`});
    chargeCreated = true;
    if (paymentMethod === 'pix' && !checkout.brCode) throw new Error('O provedor não retornou um código Pix utilizável. A cobrança pode estar ativa; verifique com o estabelecimento antes de tentar novamente.');
    if (paymentMethod === 'card' && !checkout.paymentLinkUrl) throw new Error('O Mercado Pago não retornou um link de checkout válido.');
    await pool.query(
      `UPDATE cardapio_payment_transactions SET provider_charge_id=$2,status='active',br_code=$3,qr_code_image=$4,
       payment_link_url=$5,provider_payload=$6::jsonb,updated_at=NOW() WHERE order_id=$1 AND correlation_id=$7`,
      [firstOrderId,checkout.providerChargeId||checkout.preferenceId||null,checkout.brCode||null,checkout.qrCodeImage||null,checkout.paymentLinkUrl||null,JSON.stringify(checkout.payload||{}),correlationId]
    );
    return res.status(201).json({success:true,orderId:firstOrderId,account:{tableNumber,orderCount:account.length,subtotal:subtotalCents/100,platformFee:feeCents/100,total:amountCents/100},payment:{provider,method:paymentMethod,status:'pending',amount:amountCents/100,brCode:checkout.brCode||null,qrCodeImage:checkout.qrCodeImage||null,paymentLinkUrl:checkout.paymentLinkUrl||null,expiresAt:checkout.expiresAt||null}});
  } catch (error) {
    await client.query('ROLLBACK').catch(()=>{});
    if (correlationId && firstOrderId && !chargeCreated) {
      await pool.query("UPDATE cardapio_orders SET delivery_data=delivery_data-'tableAccountPaymentPending'-'tableAccountOrderIds'-'tableAccountFeeCents'-'tableAccountSubtotalCents'-'tableAccountTotalCents'-'tableAccountCorrelationId'-'tableAccountPaymentMethod',updated_at=NOW() WHERE store_id=$1 AND table_number=$2 AND delivery_data->>'tableAccountCorrelationId'=$3",[storeId,tableNumber,correlationId]).catch(()=>{});
      await pool.query("UPDATE cardapio_payment_transactions SET status='failed',updated_at=NOW() WHERE order_id=$1 AND correlation_id=$2 AND status<>'paid'",[firstOrderId,correlationId]).catch(()=>{});
    }
    console.error('[CARDAPIO-ORDERS] Checkout agregado da mesa falhou:',error.message);
    const safeMessage = chargeCreated
      ? 'O provedor pode ter criado a cobrança, mas os dados não puderam ser exibidos. Não tente pagar novamente; solicite a conferência ao estabelecimento.'
      : String(error.message||'Não foi possível iniciar o pagamento. Nenhum pagamento foi confirmado.');
    return res.status(502).json({success:false,error:safeMessage.slice(0,700)});
  } finally { client.release(); }
});

// Confirma o pagamento presencial da conta inteira; associa a taxa só à primeira comanda.
router.post('/close-table', requireMerchant, async (req, res) => {
  const tableNumber = cleanText(req.body?.tableNumber,40);
  const paymentMethod = String(req.body?.paymentMethod||'').toLowerCase();
  const expectedTotalCents = Number(req.body?.expectedTotalCents);
  if (!tableNumber || !['cash','card'].includes(paymentMethod) || !Number.isInteger(expectedTotalCents) || expectedTotalCents < 0) {
    return res.status(400).json({success:false,error:'Informe a mesa e confirme pagamento em dinheiro ou cartão.'});
  }
  const storeId = req.merchant.storeId;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))',[storeId,tableNumber]);
    const open = await client.query(
      `SELECT id,subtotal_cents,delivery_data FROM cardapio_orders
       WHERE store_id=$1 AND order_type='table' AND table_number=$2
         AND delivery_data->>'tableAccount'='true' AND payment_status='awaiting_in_person'
       ORDER BY created_at,id FOR UPDATE`,
      [storeId,tableNumber]
    );
    if (!open.rowCount) {
      await client.query('ROLLBACK');
      return res.status(409).json({success:false,error:'Não há comandas abertas para esta mesa.'});
    }
    if (open.rows.some(row=>row.delivery_data?.tableAccountPaymentPending===true)) {
      await client.query('ROLLBACK');
      return res.status(409).json({success:false,error:'Há um Pix pendente para esta mesa. Aguarde a confirmação antes de fechar a conta presencialmente.'});
    }
    const feeResult = await client.query("SELECT fee_cents FROM platform_order_fee_settings WHERE setting_id='default'");
    const platformFeeCents = Math.max(0,Number(feeResult.rows[0]?.fee_cents)||0);
    const subtotalCents = open.rows.reduce((sum,row)=>sum+Number(row.subtotal_cents||0),0);
    if (subtotalCents + platformFeeCents !== expectedTotalCents) {
      await client.query('ROLLBACK');
      return res.status(409).json({success:false,error:'A conta mudou desde a prévia. Atualize o total e confirme novamente.'});
    }
    const firstOrderId = open.rows[0].id;
    const ids = open.rows.map(row=>row.id);
    const updated = await client.query(
      `UPDATE cardapio_orders o
       SET payment_status='paid',payment_method=$3,
           platform_fee_cents=CASE WHEN o.id=$4 THEN $5 ELSE 0 END,
           total_cents=o.subtotal_cents+CASE WHEN o.id=$4 THEN $5 ELSE 0 END,
           updated_at=NOW()
       WHERE o.id=ANY($1::varchar[]) AND o.store_id=$2
       RETURNING o.id,o.subtotal_cents,o.total_cents,o.platform_fee_cents`,
      [ids,storeId,paymentMethod,firstOrderId,platformFeeCents]
    );
    await client.query('COMMIT');
    orderEvents.emit('order.tableAccountSettled',{storeId,tableNumber,paymentMethod,orders:updated.rows});
    return res.json({success:true,account:{tableNumber,orderCount:updated.rowCount,orderIds:ids,subtotal:subtotalCents/100,platformFee:platformFeeCents/100,total:(subtotalCents+platformFeeCents)/100,paymentMethod}});
  } catch (error) {
    await client.query('ROLLBACK').catch(()=>{});
    console.error('[CARDAPIO-ORDERS] Fechamento da conta da mesa:',error.message);
    return res.status(500).json({success:false,error:'Não foi possível fechar a conta da mesa.'});
  } finally {
    client.release();
  }
});

router.post('/:orderId/confirm-in-person', requireMerchant, async (req, res) => {
  const orderId = String(req.params.orderId || '').trim();
  const storeId = req.merchant.storeId;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const updated = await client.query(
      `UPDATE cardapio_orders
       SET payment_status='paid', updated_at=NOW()
       WHERE id=$1 AND store_id=$2 AND payment_status='awaiting_in_person'
         AND payment_method IN ('cash','card')
         AND COALESCE(delivery_data->>'tableAccount','false')<>'true'
       RETURNING id,store_id,order_type,customer_name,customer_phone,table_number,observations,
                 subtotal_cents,total_cents,delivery_fee_cents,platform_fee_cents,status,payment_method,payment_status,created_at`,
      [orderId, storeId]
    );
    if (!updated.rowCount) {
      await client.query('ROLLBACK');
      return res.status(409).json({success:false,error:'Pedido não encontrado nesta loja ou o pagamento já foi tratado.'});
    }
    const row = updated.rows[0];
    const itemRows = await client.query(
      'SELECT product_id,product_name,quantity,unit_price_cents,sector FROM cardapio_order_items WHERE order_id=$1',
      [orderId]
    );
    await client.query('COMMIT');
    const order = {
      id: row.id, storeId: row.store_id, orderType: row.order_type,
      customer: {name:row.customer_name,fullName:row.customer_name,phone:row.customer_phone,tableNumber:row.table_number},
      table: row.order_type === 'totem' ? 'Totem' : row.order_type === 'counter' ? 'Balcão' : row.order_type === 'delivery' ? 'Delivery' : 'Mesa ' + row.table_number,
      observations: row.observations || '',
      items: itemRows.rows.map(item => ({
        id:String(item.product_id),name:item.product_name,quantity:Number(item.quantity),
        price:Number(item.unit_price_cents)/100,sector:item.sector
      })),
      subtotal:Number(row.subtotal_cents)/100,total:Number(row.total_cents)/100,
      status:row.status,paymentStatus:'paid',paymentMethod:row.payment_method,
      timestamp:row.created_at
    };
    orderEvents.emit('order.paid', order);
    return res.json({success:true,order});
  } catch (error) {
    await client.query('ROLLBACK').catch(()=>{});
    console.error('[CARDAPIO-ORDERS] Confirmação presencial:', error.message);
    return res.status(500).json({success:false,error:'Não foi possível confirmar o recebimento. Tente novamente.'});
  } finally {
    client.release();
  }
});

router.get('/:orderId', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT o.id,o.store_id,o.order_type,o.status,o.payment_status,o.payment_method,o.total_cents,o.delivery_fee_cents,o.platform_fee_cents,o.delivery_data,o.created_at,
              p.status AS provider_status,p.br_code,p.qr_code_image,p.payment_link_url,p.commission_status
       FROM cardapio_orders o LEFT JOIN cardapio_payment_transactions p ON p.order_id=o.id
       WHERE o.id=$1`,
      [String(req.params.orderId)]
    );
    if (!result.rowCount) return res.status(404).json({ success: false, error: 'Pedido não encontrado.' });
    const row = result.rows[0];
    res.set('Cache-Control','no-store');
    res.json({ success: true, order: {
      id: row.id, storeId: row.store_id, orderType: row.order_type, status: row.status,
      paymentStatus: row.payment_status, paymentMethod: row.payment_method,
      total: Number(row.total_cents)/100, deliveryFee: Number(row.delivery_fee_cents || 0)/100, platformFee: Number(row.platform_fee_cents || 0)/100, deliveryDetails: row.delivery_data || null, createdAt: row.created_at,
      payment: row.provider_status ? {
        status: row.provider_status, brCode: row.br_code, qrCodeImage: row.qr_code_image,
        paymentLinkUrl: row.payment_link_url, commissionStatus: row.commission_status
      } : null
    }});
  } catch (error) {
    console.error('[CARDAPIO-ORDERS] Erro ao consultar pedido:', error.message);
    res.status(500).json({ success: false, error: 'Não foi possível consultar o pedido.' });
  }
});

module.exports = router;
