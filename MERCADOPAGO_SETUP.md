# Mercado Pago — credenciais individuais por estabelecimento

## Como funciona

- Cada comerciante usa a própria conta Mercado Pago, PF ou PJ, para receber os pagamentos dos clientes.
- No cadastro inicial da loja, o comerciante informa a Public Key, o Access Token e a chave secreta dos Webhooks da própria aplicação. Também pode atualizar essas credenciais depois no painel da loja.
- O backend valida o Access Token chamando a API oficial /users/me e confirma qual conta é a titular.
- O Access Token e segredo de Webhooks são criptografados com AES-256-GCM e salvos no Neon, vinculado ao store_id. A Public Key é armazenada junto da mesma loja.
- O comerciante não informa senha de login do Mercado Pago e não precisa usar uma conta da plataforma.
- O checkout é criado com o Access Token da loja correspondente. O dinheiro é recebido na conta Mercado Pago dessa loja.
- O webhook é tratado como aviso: o backend consulta o pagamento diretamente na API oficial com o Access Token da conta vendedora e só libera o pedido se vendedor, referência, moeda, valor e status aprovado forem correspondentes.
- A integração não depende de Client ID, Client Secret, OAuth ou segredo global de webhook da plataforma.
- A Woovi permanece disponível como alternativa, se o comerciante optar por ela.

## O que o comerciante precisa obter

1. Ter uma conta Mercado Pago ativa (PF ou PJ).
2. Acessar https://www.mercadopago.com.br/developers/panel.
3. Criar/selecionar uma aplicação na própria conta, se o painel solicitar.
4. Abrir a seção de credenciais e copiar a Public Key e o Access Token da mesma modalidade (teste ou produção), além da chave secreta de Webhooks da mesma aplicação.
5. Em Webhooks, configurar notificações de pagamentos para https://vianabar-delivery.onrender.com/mercadopago/webhook e copiar a chave secreta gerada. Colar os três valores no painel do Delivery Day e clicar em “Validar e salvar credenciais”.

Nunca solicitar senha de login, código SMS, código de autenticação ou acesso à conta do comerciante.

## Variáveis no Render

Não criar variáveis MERCADOPAGO_CLIENT_ID, MERCADOPAGO_CLIENT_SECRET, MERCADOPAGO_REDIRECT_URI, MERCADOPAGO_WEBHOOK_SECRET ou MERCADOPAGO_PKCE_ENABLED. As credenciais são individuais por loja e ficam no Neon.

Manter a variável já existente:
- PAYMENT_CREDENTIALS_ENCRYPTION_KEY: chave estável de 32 bytes usada para criptografar credenciais de pagamento. Não alterar nem substituir.

Variáveis públicas opcionais:
- PUBLIC_API_URL: https://vianabar-delivery.onrender.com (padrão).
- MERCADOPAGO_BACK_URL: endereço HTTPS para retorno após checkout (padrão https://delivery-day.netlify.app/).

## Webhook e segurança

- URL configurada nas preferências: https://vianabar-delivery.onrender.com/mercadopago/webhook.
- O webhook recebe o ID do pagamento e o ID do vendedor; o backend localiza as credenciais daquela conta, valida o HMAC com a chave de Webhooks individual e consulta GET /v1/payments/{id} na API oficial.
- A notificação sozinha nunca confirma pagamento. Primeiro a assinatura HMAC individual é validada; depois a confirmação depende da resposta autenticada da API Mercado Pago e da conciliação com o pedido no Neon.
- O backend confere collector_id, external_reference, BRL, valor em centavos e status approved.
- O navegador nunca recebe o Access Token depois de salvar e nunca pode marcar um pedido como pago.
- O endpoint exige uma conta de vendedor já cadastrada. Eventos desconhecidos são ignorados sem liberar pedidos.

## Antes de produção

1. Fazer deploy do backend e aguardar a inicialização do schema.
2. Cadastrar credenciais de uma conta de teste e validar a conta no painel do comerciante.
3. Criar um pedido de teste e concluir o checkout.
4. Confirmar que a notificação chega e que a consulta autenticada confirma somente o pedido e a loja correspondentes.
5. Testar rejeição, cancelamento e notificações duplicadas.
6. Só então cadastrar credenciais de produção e fazer teste real de baixo valor.

## Limites

- Esta implementação cria Checkout Pro e confirma pagamentos. Não implementa Split 1:N nem repasse automático da comissão da plataforma ou do motoboy.
- A confirmação do pedido e os repasses financeiros são processos separados.
- Não marcar transferência como paga sem confirmação do provedor de transferência.
- Não apagar as tabelas históricas do Sicoob sem migração de dados planejada.
