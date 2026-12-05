const express = require('express');
const router = express.Router();
const recent = new Map();
const systemPrompt = 'Você é Beto, garçom virtual simpático e prestativo do VianaBar Delivery. Responda em português brasileiro, de forma curta, clara e cordial, adequada para ser falada em voz alta. Ajude clientes com cardápio, pedidos, endereço, entrega e pagamentos; ajude comerciantes com cadastro, configuração da loja, pedidos, taxas e meios de pagamento; ajude entregadores com o funcionamento da área deles. Use a página informada e o histórico para contextualizar a resposta. Não invente status de pedidos, pagamentos, entregas, preços ou configurações e não afirme que executou ações. Não solicite senhas, tokens, chaves secretas ou dados completos de cartão. Se a dúvida exigir acesso à conta ou ação administrativa, explique o próximo passo. Se não souber, seja honesto e oriente procurar o suporte humano.';

router.post('/', async (req, res) => {
  const incoming = Array.isArray(req.body?.messages) ? req.body.messages : [];
  const message = String(req.body?.message || incoming.filter(m => m?.role === 'user').at(-1)?.content || '').trim().slice(0, 1000);
  if (!message) return res.status(400).json({ error: 'Fale ou escreva sua dúvida para o Beto.' });
  const ip = req.ip || 'unknown', now = Date.now();
  const hits = (recent.get(ip) || []).filter(time => now - time < 60000);
  if (hits.length >= 20) return res.status(429).json({ error: 'Você enviou muitas mensagens. Aguarde um minuto.' });
  hits.push(now); recent.set(ip, hits);
  const key = process.env.NVIDIA_API_KEY || process.env.NVIDIA_NIM_API_KEY || process.env.NGC_API_KEY;
  if (!key) return res.status(503).json({ error: 'Atendimento NVIDIA indisponível: a chave não está configurada no servidor.' });
  const history = incoming.filter(m => m && ['user','assistant'].includes(m.role) && typeof m.content === 'string').slice(-10).map(m => ({ role:m.role, content:m.content.slice(0,2000) }));
  if (!history.length || history[history.length-1].role !== 'user') history.push({role:'user',content:message});
  try {
    const response = await fetch(process.env.NVIDIA_API_URL || 'https://integrate.api.nvidia.com/v1/chat/completions', {
      method:'POST', headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
      body:JSON.stringify({model:process.env.NVIDIA_CHAT_MODEL || 'nvidia/nemotron-3.5-lightning-30b-a3b',temperature:0.35,max_tokens:700,messages:[{role:'system',content:systemPrompt+'\nPágina atual do usuário: '+String(req.body?.page||'/').slice(0,120)},...history]}),
      signal:AbortSignal.timeout(45000)
    });
    const data=await response.json().catch(()=>({}));
    if(!response.ok){console.error('[SUPPORT-BOT] NVIDIA error:',response.status,data?.error?.message||data?.detail||'request failed');return res.status(502).json({error:'O atendimento está temporariamente indisponível. Tente novamente.'});}
    const reply=data?.choices?.[0]?.message?.content;
    if(!reply)return res.status(502).json({error:'Não recebi uma resposta válida. Tente novamente.'});
    return res.json({reply:String(reply).slice(0,3000)});
  } catch(error){console.error('[SUPPORT-BOT] Request failed:',error.message);return res.status(502).json({error:'Falha ao consultar o atendimento. Tente novamente.'});}
});
module.exports=router;
