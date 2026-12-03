(() => {
  if (document.getElementById('dd-support-root')) return;
  const css = document.createElement('style');
  css.textContent = \`
  #dd-support-root{position:fixed;right:20px;bottom:22px;z-index:99999;font-family:Arial,sans-serif}
  #dd-support-launch{border:0;background:transparent;cursor:pointer;filter:drop-shadow(0 7px 12px #0003);padding:0;animation:ddFloat 3s ease-in-out infinite}
  .dd-bot{width:88px;height:112px;position:relative;display:flex;align-items:center;flex-direction:column}
  .dd-hat{width:38px;height:19px;background:#fff;border:2px solid #d8e1e8;border-radius:16px 16px 5px 5px;position:absolute;top:0;z-index:3}
  .dd-head{width:62px;height:49px;background:linear-gradient(145deg,#fff,#dce8ef);border:2px solid #a9bac6;border-radius:19px;position:absolute;top:14px;z-index:2;box-shadow:inset 0 -5px 0 #d3e0e7}
  .dd-face{position:absolute;left:10px;top:12px;width:40px;height:19px;background:#142b3a;border-radius:10px;display:flex;justify-content:center;gap:10px;align-items:center}
  .dd-eye{width:6px;height:8px;background:#65e4ff;border-radius:50%;box-shadow:0 0 7px #65e4ff}
  .dd-smile{position:absolute;left:24px;top:35px;width:13px;height:6px;border-bottom:2px solid #f47a35;border-radius:50%}
  .dd-body{position:absolute;top:58px;width:52px;height:40px;border-radius:15px 15px 18px 18px;background:linear-gradient(145deg,#ff8a43,#e95c25);border:2px solid #d84e1e}
  .dd-apron{position:absolute;top:7px;left:8px;width:32px;height:25px;border-radius:6px 6px 10px 10px;background:#173d4d;border:2px solid #d6e5e9}
  .dd-arm{position:absolute;top:62px;width:12px;height:28px;border-radius:9px;background:#dbe6ec;border:2px solid #9fb2bf;transform-origin:top center}
  .dd-arm.left{left:8px;transform:rotate(25deg)}
  .dd-arm.right{right:7px;transform:rotate(-35deg);animation:ddWave 1.6s ease-in-out infinite}
  .dd-tray{position:absolute;right:-3px;top:56px;width:30px;height:7px;background:#b9c8d1;border:2px solid #718895;border-radius:50%;transform:rotate(-8deg)}
  .dd-dome{position:absolute;right:2px;top:47px;font-size:13px}
  .dd-hover{position:absolute;bottom:0;width:43px;height:9px;background:#73d9f2;opacity:.35;filter:blur(5px);border-radius:50%}
  @keyframes ddFloat{0%,100%{transform:translateY(0)}50%{transform:translateY(-7px)}}
  @keyframes ddWave{0%,100%{transform:rotate(-35deg)}50%{transform:rotate(-75deg)}}
  #dd-support-panel{display:none;position:absolute;right:0;bottom:120px;width:min(350px,calc(100vw - 28px));height:440px;max-height:65vh;background:#fff;border-radius:18px;box-shadow:0 12px 40px #102b3b40;overflow:hidden;border:1px solid #e5edf1}
  #dd-support-panel.open{display:flex;flex-direction:column}
  .dd-chat-head{background:linear-gradient(120deg,#f36c2d,#ff914f);color:#fff;padding:14px 16px;font-weight:700}
  .dd-chat-head small{display:block;font-weight:400;opacity:.9;margin-top:3px}
  #dd-chat-messages{padding:13px;overflow:auto;flex:1;background:#f7fafb;display:flex;flex-direction:column;gap:9px}
  .dd-msg{max-width:88%;padding:10px 12px;border-radius:13px;font-size:13px;line-height:1.4;white-space:pre-wrap}
  .dd-msg.bot{background:#fff;border:1px solid #e4ecef;align-self:flex-start;color:#20333d}
  .dd-msg.user{background:#e9f8ee;align-self:flex-end;color:#193d2a}
  .dd-chat-form{display:flex;gap:7px;padding:10px;border-top:1px solid #e7edef}
  #dd-chat-input{min-width:0;flex:1;border:1px solid #d5e0e5;border-radius:22px;padding:11px 13px;font-size:14px;outline:none}
  #dd-chat-send{border:0;border-radius:50%;width:40px;background:#f36c2d;color:white;font-size:18px;cursor:pointer}
  @media(max-width:600px){#dd-support-root{right:12px;bottom:14px}.dd-bot{transform:scale(.9);transform-origin:bottom right}#dd-support-panel{bottom:108px}}
  \`;
  document.head.appendChild(css);
  const root=document.createElement('div');root.id='dd-support-root';
  root.innerHTML=\`
    <section id="dd-support-panel" aria-label="Atendimento Delivery Day">
      <header class="dd-chat-head">🍽️ Beto, seu garçom virtual<small>Ajuda para clientes e comerciantes</small></header>
      <div id="dd-chat-messages"><div class="dd-msg bot">Olá! Eu sou o Beto 🤖🍊. Posso ajudar com pedidos, pagamentos, cadastro da loja e uso do Delivery Day. O que você precisa?</div></div>
      <form class="dd-chat-form" id="dd-chat-form"><input id="dd-chat-input" maxlength="1000" placeholder="Digite sua dúvida..." autocomplete="off" required><button id="dd-chat-send" aria-label="Enviar">➤</button></form>
    </section>
    <button id="dd-support-launch" aria-label="Abrir atendimento">
      <div class="dd-bot"><div class="dd-hat"></div><div class="dd-head"><div class="dd-face"><i class="dd-eye"></i><i class="dd-eye"></i></div><div class="dd-smile"></div></div><div class="dd-arm left"></div><div class="dd-arm right"></div><div class="dd-tray"></div><div class="dd-dome">🍲</div><div class="dd-body"><div class="dd-apron"></div></div><div class="dd-hover"></div></div>
    </button>\`;
  document.body.appendChild(root);
  const panel=root.querySelector('#dd-support-panel'), launch=root.querySelector('#dd-support-launch'), form=root.querySelector('#dd-chat-form'), input=root.querySelector('#dd-chat-input'), messages=root.querySelector('#dd-chat-messages');
  launch.addEventListener('click',()=>{panel.classList.toggle('open');if(panel.classList.contains('open'))input.focus()});
  function add(text,who){const el=document.createElement('div');el.className='dd-msg '+who;el.textContent=text;messages.appendChild(el);messages.scrollTop=messages.scrollHeight;return el}
  form.addEventListener('submit',async e=>{e.preventDefault();const message=input.value.trim();if(!message)return;add(message,'user');input.value='';const waiting=add('O Beto está pensando…','bot');const send=form.querySelector('button');send.disabled=true;
    try{const res=await fetch('/api/support-bot',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message, page:location.pathname})});const data=await res.json();waiting.textContent=data.reply||data.error||'Não consegui responder agora. Tente novamente.'}
    catch(_){waiting.textContent='Não consegui conectar ao atendimento agora. Tente novamente em instantes.'}
    finally{send.disabled=false;messages.scrollTop=messages.scrollHeight}
  });
})();