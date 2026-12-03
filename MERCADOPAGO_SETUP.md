# Mercado Pago — conexão por estabelecimento

## Fluxo implementado nesta branch

- Cada comerciante conecta a própria conta Mercado Pago pelo OAuth oficial.
- O backend recebe access token e refresh token no callback e armazena ambos cifrados com AES-256-GCM no Neon, vinculados ao `store_id`.
- O comerciante escolhe Mercado Pago ou Ovi/Woovi como provedor Pix no painel.
- Para Mercado Pago, o backend cria uma preferência Checkout Pro com valor recalculado no servidor e referência única do pedido.
- O cliente é encaminhado ao checkout hospedado pelo Mercado Pago.
- O webhook valida a assinatura HMAC, consulta o pagamento na API usando o token da conta vendedora, confere vendedor, referência, moeda e valor; somente `approved` marca o pedido como pago e emite o evento de liberação.
- Tokens são renovados usando refresh token quando estão próximos do vencimento.
- A Woovi continua como opção alternativa sem alteração no fluxo de cobrança.

## Variáveis necessárias no Render

Configurar no serviço backend:

- `MERCADOPAGO_CLIENT_ID`: Application ID da aplicação Mercado Pago da plataforma.
- `MERCADOPAGO_CLIENT_SECRET`: Client Secret da mesma aplicação.
- `MERCADOPAGO_REDIRECT_URI`: URL exata cadastrada na aplicação: `https://vianabar-delivery.onrender.com/mercadopago/oauth/callback`.
- `MERCADOPAGO_WEBHOOK_SECRET`: chave secreta de assinatura dos Webhooks da aplicação.
- `MERCADOPAGO_PKCE_ENABLED`: `true` somente depois de habilitar PKCE nas configurações da aplicação Mercado Pago; o padrão é desativado.
- `PUBLIC_API_URL`: `https://vianabar-delivery.onrender.com` (opcional; esse é o padrão).
- `MERCADOPAGO_BACK_URL`: URL HTTPS do frontend para retorno do checkout (opcional; padrão `https://delivery-day.netlify.app/`).
- `MERCADOPAGO_FRONTEND_URL`: URL base do frontend para retornar o comerciante após autorizar (opcional; padrão `https://delivery-day.netlify.app`).
- `PAYMENT_CREDENTIALS_ENCRYPTION_KEY`: chave de 32 bytes já usada para cifrar credenciais de pagamento; deve permanecer estável.

## Configuração no painel Mercado Pago

1. Criar/selecionar a aplicação de marketplace no painel de desenvolvedores.
2. Habilitar OAuth e cadastrar exatamente a URL de retorno indicada acima. Para proteção adicional, habilitar também PKCE (S256) na aplicação e definir `MERCADOPAGO_PKCE_ENABLED=true` no Render; o verificador é armazenado cifrado e usado uma única vez no callback.
3. Configurar Webhooks para eventos de pagamento, apontando para `https://vianabar-delivery.onrender.com/mercadopago/webhook`.
4. Copiar a chave secreta dos Webhooks para `MERCADOPAGO_WEBHOOK_SECRET`.
5. Configurar as credenciais da aplicação no Render, manter `PAYMENT_CREDENTIALS_ENCRYPTION_KEY` estável e definir `MERCADOPAGO_FRONTEND_URL=https://delivery-day.netlify.app`. Se PKCE estiver habilitado no painel, também definir `MERCADOPAGO_PKCE_ENABLED=true`.
6. Fazer o deploy do backend e aguardar a inicialização.
7. O comerciante entra no painel do estabelecimento, escolhe Mercado Pago e clica em “Conectar minha conta Mercado Pago”. A autorização acontece no domínio oficial do Mercado Pago.

## Limites importantes

- Esta integração implementa checkout e confirmação automática de pagamento; não implementa Split 1:N.
- O Split 1:N continua condicionado à liberação comercial específica do Mercado Pago. Ter CNPJ não garante essa liberação.
- O checkout Mercado Pago não deve ser anunciado como pulverização automática entre comerciante, plataforma e motoboy.
- A confirmação do pedido e os repasses financeiros são processos separados.
- O serviço antigo de obrigações de motoboy registra vencimentos/lotes, mas não executa uma transferência bancária real. O código atualmente registra vencimento 24 horas após a entrega. Não existe nesta implementação comprovação de prazo semanal da plataforma, prazo de 48 horas para motoboy ou bloqueio automático por inadimplência.
- Não remover nem apagar as tabelas históricas Sicoob sem uma migração de dados planejada. Elas não são usadas pelo novo checkout Mercado Pago.
- Não marcar repasse como pago sem confirmação autenticada do provedor de transferência.

## Antes de produção

- Definir as credenciais da aplicação e a URL de retorno no painel Mercado Pago.
- Configurar as variáveis do Render.
- Fazer autorização OAuth com uma conta de teste.
- Criar pedido Pix de teste e confirmar que o webhook chega e libera somente o pedido correspondente.
- Fazer teste de ponta a ponta com pagamento real de baixo valor antes de habilitar para todos.
