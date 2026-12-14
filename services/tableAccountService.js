'use strict';

const ACCOUNT_KEYS = [
  'tableAccountPaymentPending','tableAccountOrderIds','tableAccountFeeCents',
  'tableAccountSubtotalCents','tableAccountTotalCents','tableAccountCorrelationId',
  'tableAccountPaymentMethod'
];

function accountMeta(deliveryData) {
  const data = deliveryData && typeof deliveryData === 'object' ? deliveryData : {};
  if (data.tableAccount !== true || data.tableAccountPaymentPending !== true) return null;
  const ids = Array.isArray(data.tableAccountOrderIds) ? data.tableAccountOrderIds.map(String) : [];
  if (!ids.length) return null;
  return {
    ids,
    feeCents: Math.max(0, Number(data.tableAccountFeeCents) || 0),
    subtotalCents: Math.max(0, Number(data.tableAccountSubtotalCents) || 0),
    totalCents: Math.max(0, Number(data.tableAccountTotalCents) || 0),
    tableNumber: String(data.tableAccountTableNumber || '')
  };
}

async function settle(client, row, paymentMethod) {
  const meta = accountMeta(row.delivery_data);
  if (!meta) return null;
  if (!meta.ids.includes(String(row.order_id || row.id))) throw new Error('A comanda principal não pertence à conta da mesa.');
  const locked = await client.query(
    `SELECT id,store_id,table_number,subtotal_cents FROM cardapio_orders
     WHERE id=ANY($1::varchar[]) AND store_id=$2 AND order_type='table' FOR UPDATE`,
    [meta.ids,row.store_id]
  );
  if (locked.rowCount !== meta.ids.length || locked.rows.some(item=>String(item.table_number)!==String(row.table_number))) {
    throw new Error('A conta da mesa mudou; não foi possível liquidar todas as comandas.');
  }
  const total = locked.rows.reduce((sum,item)=>sum+Number(item.subtotal_cents||0),0);
  if (total !== meta.subtotalCents || total + meta.feeCents !== meta.totalCents || meta.totalCents !== Number(row.amount_cents)) {
    throw new Error('O total da conta não corresponde às comandas atuais.');
  }
  const updated = await client.query(
    `UPDATE cardapio_orders o SET payment_status='paid',payment_method=$3,
       platform_fee_cents=CASE WHEN o.id=$4 THEN $5 ELSE 0 END,
       total_cents=o.subtotal_cents+CASE WHEN o.id=$4 THEN $5 ELSE 0 END,
       delivery_data=o.delivery_data-'tableAccountPaymentPending'-'tableAccountOrderIds'-'tableAccountFeeCents'-'tableAccountSubtotalCents'-'tableAccountTotalCents'-'tableAccountCorrelationId'-'tableAccountPaymentMethod',updated_at=NOW()
     WHERE o.id=ANY($1::varchar[]) AND o.store_id=$2 RETURNING o.id,o.subtotal_cents,o.total_cents,o.platform_fee_cents`,
    [meta.ids,row.store_id,paymentMethod,String(row.order_id||row.id),meta.feeCents]
  );
  return {tableNumber:String(row.table_number),orderIds:meta.ids,feeCents:meta.feeCents,subtotalCents:total,totalCents:meta.totalCents,orders:updated.rows};
}

async function release(client, row) {
  const meta = accountMeta(row.delivery_data);
  if (!meta) return null;
  await client.query(
    `UPDATE cardapio_orders SET delivery_data=delivery_data-'tableAccountPaymentPending'-'tableAccountOrderIds'-'tableAccountFeeCents'-'tableAccountSubtotalCents'-'tableAccountTotalCents'-'tableAccountCorrelationId'-'tableAccountPaymentMethod',updated_at=NOW()
     WHERE id=ANY($1::varchar[]) AND store_id=$2 AND payment_status='awaiting_in_person'`,
    [meta.ids,row.store_id]
  );
  return {tableNumber:String(row.table_number),orderIds:meta.ids};
}

module.exports = { accountMeta, settle, release };
