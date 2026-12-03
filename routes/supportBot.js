const express = require('express');
const router = express.Router();

const recent = new Map();
router.post('/', async (req, res) => {
  const message = String(req.body?.message || '').trim().slice(0, 1000);
  if (!message) return res.status(400).json({ error: 'Digite sua dúvida para o Beto.' });
  const ip = req.ip || 'unknown';
  const now = Date.now();
  const last = recent.get(ip) || 0;
  if (now - last < 2500) return res.status(429).json({ error: 'Aguarde um instante antes de enviar outra mensagem.' });
  recent.set(ip, now);

  const key = process.env.NVIDIA_API_KEY || process.env.NVIDIA_NIM_API_KEY || process.env.NGC_API_KEY;
  if (!key) return res.status(503).json({ error: 'O atendimento inteligente ainda está aguardando a configuração segura da NVIDIA no servidor.' });

  try {
    const response = await fetch(process.env.NVIDIA_API_URL || 'https://integrate.api.nvidia.com/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: process.env.NVIDIA_CHAT_MODEL || 'meta/llama-3.3-70b-instruct',
        temperature: 0.35,
        max_tokens: 450,
        messages: [
          { role: 'system', content: 'Você é Beto, o garçom virtual simpático do Delivery Day. Responda sempre em português brasileiro, de forma curta, clara e cordial. Ajude clientes com pedidos, cardápio, entrega e pagamentos; ajude comerciantes com cadastro, configuração da loja, pedidos e meios de pagamento. Não invente status de pedidos, pagamentos, entregas, preços ou configurações. Não solicite senhas, tokens, chaves secretas nem dados completos de cartão. Se a dúvida exigir acesso à conta ou ação administrativa, explique o próximo passo sem afirmar que executou a ação. Se não souber, diga com honestidade e oriente procurar o suporte humano.' },
          { role: 'user', content: 'Página: ' + String(req.body?.page || '/').slice(0, 120) + '\\nDúvida: ' + message }
        ]
      })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      console.error('[SUPPORT-BOT] NVIDIA error:', response.status, data?.error?.message || data?.detail || 'request failed');
      return res.status(502).json({ error: 'O atendimento está temporariamente indisponível. Tente novamente.' });
    }
    const reply = data?.choices?.[0]?.message?.content;
    if (!reply) return res.status(502).json({ error: 'Não recebi uma resposta válida. Tente novamente.' });
    return res.json({ reply: String(reply).slice(0, 3000) });
  } catch (error) {
    console.error('[SUPPORT-BOT] Request failed:', error.message);
    return res.status(502).json({ error: 'Falha ao consultar o atendimento. Tente novamente.' });
  }
});
module.exports = router;