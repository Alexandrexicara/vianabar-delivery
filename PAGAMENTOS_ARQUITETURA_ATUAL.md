# Arquitetura atual de pedidos e pagamentos — VianaBar

Última revisão: 03/12/2026.

## 1. Provedores por comerciante

Cada estabelecimento usa um único provedor de recebimento por vez. O pedido carrega o identificador da loja e o backend consulta a configuração daquela loja. Nunca misturar credenciais, cobranças ou repasses de comerciantes diferentes.

- **Mercado Pago:** cada comerciante cadastra a própria Public Key e o próprio Access Token no painel da loja. O backend valida o token na API oficial, criptografa o segredo e o salva no Neon vinculado ao store_id. O checkout é criado com o token da loja, e o pagamento é recebido na conta Mercado Pago do comerciante. A plataforma não recebe o valor do pedido.
- **Ovi/Woovi:** alternativa mantida. Cada estabelecimento usa seu próprio AppID, armazenado criptografado, com cobrança Pix criada no backend.
- Cada loja escolhe Mercado Pago ou Woovi em merchant_settings.settings.paymentProvider. Se não houver escolha, o comportamento legado permanece Woovi.

## 2. Checkout Mercado Pago

1. O comerciante cria/usa sua própria conta Mercado Pago e obtém a Public Key e o Access Token no Mercado Pago Developers.
2. No painel do Delivery Day, informa a Public Key, o Access Token e a chave secreta dos Webhooks da própria aplicação. O backend valida o Access Token por meio de GET /users/me e associa o ID da conta ao store_id.
3. O Access Token e o segredo de Webhooks são armazenados criptografados no Neon; nunca é devolvido ao navegador nem colocado em variáveis globais do Render.
4. O checkout cria uma preferência Checkout Pro usando o Access Token daquela loja, total calculado no servidor e external_reference igual ao ID do pedido.
5. O cliente conclui o pagamento no ambiente do Mercado Pago; o dinheiro é recebido na conta do comerciante.
6. A notificação do Mercado Pago é apenas um aviso. O backend valida o HMAC com o segredo individual de Webhooks e consulta o pagamento na API com o Access Token da conta vendedora e confere vendedor, referência, moeda e valor.
7. O pedido só é marcado como pago quando o status consultado é approved e todos os dados correspondem ao pedido no Neon.
8. Esta integração não implementa Split 1:N nem transferência automática da comissão ou do motoboy. A confirmação do pedido é separada dos repasses.

## 3. Checkout Ovi/Woovi

1. O cliente envia o carrinho e o storeId; o backend busca os produtos ativos no Neon e recalcula preço e total. Valores enviados pelo navegador nunca são autoridade.
2. O pedido e os itens são persistidos no PostgreSQL/Neon antes da chamada ao provedor.
3. O backend usa o AppID Woovi criptografado e vinculado ao storeId para criar a cobrança em centavos.
4. O pedido permanece pendente. A página mostra QR Code / Pix Copia e Cola devolvido pela Woovi.
5. O webhook autenticado e idempotente confirma o pagamento somente após conciliar correlationID e valor em centavos.
6. Após o pagamento, o evento libera o pedido para cozinha e atualiza comerciante, garçom e cliente.

### Comissão da plataforma na Ovi

A regra comercial aceita para a Ovi é 15% do valor de cada venda, transferidos por Pix Out da conta Woovi do próprio comerciante para a chave Pix da plataforma. Não é um split enviado pelo navegador e não é uma tarifa por item.

- A cobrança entra na conta Woovi do comerciante.
- Após o webhook confirmar o pagamento, o backend cria e aprova um Pix Out de 15% usando a conta do comerciante.
- A transferência só aparece como concluída depois do evento de confirmação da Woovi.
- A conta do comerciante precisa ter Pix Out habilitado.
- Se a transferência tiver resultado incerto ou falhar, o sistema registra needs_review; nunca repete uma transferência às cegas.
- A chave Pix de destino da plataforma é configurada somente no backend.

## 4. Dinheiro e cartão na mesa

Dinheiro e cartão presencial não são cobranças Pix Mercado Pago ou Woovi. O pedido é registrado com estado awaiting_in_person, aparece para o comerciante e chama o garçom. O sistema não pode marcar como pago apenas porque o cliente clicou no botão. A confirmação manual segura pelo comerciante/garçom deve ser registrada separadamente da confirmação automática do provedor.

## 5. Persistência e isolamento

- Pedidos do cardápio, itens, transações, webhooks e repasses da comissão ficam no Neon.
- Todo pedido está vinculado a store_id.
- Os produtos são consultados por store_id; preço e setor são lidos do banco.
- WebSocket entrega pedidos e avisos somente às telas identificadas com o mesmo estabelecimento.
- Pedidos ativos são recuperados do Neon quando o backend reinicia.

## 6. Proteção de credenciais e webhooks

- Public Key, Access Token e segredo de Webhooks do Mercado Pago pertencem ao comerciante; Access Token e segredo de Webhooks são armazenados com AES-256-GCM usando PAYMENT_CREDENTIALS_ENCRYPTION_KEY, que fica somente no ambiente do backend.
- AppID Woovi por comerciante e a chave Pix da plataforma também são armazenados com AES-256-GCM.
- Não enviar tokens, AppID ou chave Pix ao HTML, JavaScript público, localStorage ou logs.
- A notificação do Mercado Pago não é considerada prova de pagamento: o backend consulta a API oficial com o token do vendedor, valida collector_id, pedido, moeda, valor e status approved.
- Webhooks Woovi validam a assinatura RSA-SHA256 oficial sobre o corpo bruto e conciliam correlationID e valor.
- O navegador não pode marcar PIX/cartão como pago.
- As rotas legadas que simulavam confirmação permanecem desativadas.

## 7. Configuração necessária antes de receber dinheiro real

Variáveis do backend:
- PAYMENT_CREDENTIALS_ENCRYPTION_KEY: chave AES de 32 bytes, já provisionada no Render.
- WOOVI_WEBHOOK_AUTH_TOKEN: token de autorização dos webhooks, já provisionado no Render.
- WOOVI_API_BASE_URL: produção https://api.woovi.com.
- WOOVI_WEBHOOK_URL: endpoint público HTTPS do Render.
- PUBLIC_API_URL: https://vianabar-delivery.onrender.com (opcional; padrão do serviço Mercado Pago).

Não configurar credenciais Mercado Pago globais no Render. Cada comerciante informa a Public Key e o Access Token no painel da própria loja.

## 8. Estado do Sicoob e repasses

As tabelas históricas Sicoob continuam preservadas, mas não são utilizadas pelo novo checkout Mercado Pago. O pagamento do motoboy e a cobrança da mensalidade da plataforma são fluxos separados. Não considerar repasses concluídos sem confirmação do provedor de transferência.

## 9. Motoboys

O pagamento do motoboy é outro fluxo: obrigação fixa por entrega, vinculada a comerciante, motoboy e pedido. Não calcular o valor do motoboy como percentual da venda. A transferência só pode ser marcada como paga após confirmação do provedor.
