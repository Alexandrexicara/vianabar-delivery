(() => {
  if (document.getElementById('dd-support-root')) return;
  const API = 'https://vianabar-delivery.onrender.com/api/support-bot';
  const css = document.createElement('style');
  css.textContent = \`
  #dd-support-root{position:fixed;right:20px;bottom:18px;z-index:2147483000;font-family:Inter,Arial,sans-serif;color:#20303c}
  #dd-support-launch{width:116px;height:150px;border:0;background:transparent;padding:0;cursor:pointer;filter:drop-shadow(0 9px 12px #142b3b35);animation:ddFloat 3.2s ease-in-out infinite}
  #dd-support-launch:focus-visible{outline:3px solid #ff8b43;border-radius:24px}
  .dd-bot-svg{width:100%;height:100%;overflow:visible}.dd-bot-arm{transform-box:fill-box;transform-origin:top center}
  #dd-support-launch:hover .dd-arm-right{animation:ddWave .65s ease-in-out infinite alternate}
  #dd-support-root.listening .dd-arm-left{animation:ddWave .8s ease-in-out infinite alternate}
  #dd-support-root.speaking .dd-mouth{animation:ddTalk .18s ease-in-out infinite alternate;transform-origin:center}
  #dd-support-root.thinking .dd-eye{animation:ddThink .5s ease-in-out infinite alternate}
  .dd-bot-shadow{width:54px;height:9px;background:#162c3b35;filter:blur(5px);border-radius:50%;margin:-5px auto 0}
  #dd-support-panel{display:none;position:absolute;right:0;bottom:155px;width:min(365px,calc(100vw - 24px));height:490px;max-height:calc(100dvh - 190px);background:#fff;border:1px solid #e6edf1;border-radius:20px;box-shadow:0 18px 60px #102b3b40;overflow:hidden}
  #dd-support-panel.open{display:flex;flex-direction:column}
  .dd-chat-head{display:flex;align-items:center;gap:10px;background:linear-gradient(120deg,#15384b,#e96c32);color:#fff;padding:13px 15px}
  .dd-head-icon{width:39px;height:39px;border-radius:12px;background:#ffffff25;display:grid;place-items:center;font-size:23px}
  .dd-head-copy{font-weight:800;font-size:14px}.dd-head-copy small{display:block;font-weight:400;font-size:11px;margin-top:3px;opacity:.9}
  #dd-chat-close{margin-left:auto;border:0;background:transparent;color:#fff;font-size:24px;cursor:pointer}
  #dd-chat-messages{padding:13px;overflow:auto;flex:1;background:#f6f9fa;display:flex;flex-direction:column;gap:9px}
  .dd-msg{max-width:88%;padding:10px 12px;border-radius:13px;font-size:13px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere}
  .dd-msg.bot{background:#fff;border:1px solid #e3ebef;align-self:flex-start;color:#20333d;border-bottom-left-radius:4px}
  .dd-msg.user{background:#eaf7ed;align-self:flex-end;color:#193d2a;border-bottom-right-radius:4px}
  .dd-chat-tools{display:flex;align-items:center;gap:8px;padding:10px 11px;border-top:1px solid #e8eef0;background:#fff}
  #dd-chat-input{min-width:0;flex:1;height:40px;border:1px solid #d5e0e5;border-radius:22px;padding:0 13px;font-size:13px;outline-color:#e96c32}
  .dd-tool-btn{border:0;width:40px;height:40px;border-radius:50%;background:#e96c32;color:white;font-size:18px;cursor:pointer}
  #dd-chat-mic{background:#183e50}#dd-chat-mic.active{background:#d62f42;animation:ddPulse 1s infinite}
  #dd-chat-send:disabled{opacity:.45;cursor:wait}.dd-chat-foot{font-size:10px;color:#87959d;padding:0 13px 9px;background:#fff}
  @keyframes ddFloat{0%,100%{transform:translateY(0) rotate(-1deg)}50%{transform:translateY(-8px) rotate(1deg)}}
  @keyframes ddWave{from{transform:rotate(-12deg)}to{transform:rotate(24deg)}}@keyframes ddTalk{from{transform:scaleY(.5)}to{transform:scaleY(1.6)}}
  @keyframes ddThink{from{opacity:.45}to{opacity:1}}@keyframes ddPulse{50%{box-shadow:0 0 0 7px #d62f4230}}
  @media(max-width:600px){#dd-support-root{right:8px;bottom:9px}#dd-support-launch{width:98px;height:130px}#dd-support-panel{right:0;bottom:132px;width:calc(100vw - 16px);height:min(490px,calc(100dvh - 155px))}}
  @media(prefers-reduced-motion:reduce){#dd-support-launch,.dd-tool-btn{animation:none!important}}
  \`;
  document.head.appendChild(css);
  const root=document.createElement('div');root.id='dd-support-root';
  root.innerHTML=\`
  <section id="dd-support-panel" aria-label="Atendimento do Delivery Day">
    <header class="dd-chat-head"><div class="dd-head-icon">🍽️</div><div class="dd-head-copy">Beto, seu garçom virtual<small>Estou aqui para ajudar você</small></div><button id="dd-chat-close" aria-label="Fechar">×</button></header>
    <div id="dd-chat-messages" aria-live="polite"><div class="dd-msg bot">Olá! Eu sou o Beto, seu garçom virtual. Pode falar comigo ou escrever sua dúvida. Como posso ajudar?</div></div>
    <form class="dd-chat-tools" id="dd-chat-form"><input id="dd-chat-input" maxlength="1000" placeholder="Escreva sua dúvida..." autocomplete="off"><button class="dd-tool-btn" id="dd-chat-mic" type="button" aria-label="Falar com Beto" title="Falar com Beto">🎙</button><button class="dd-tool-btn" id="dd-chat-send" aria-label="Enviar" title="Enviar">➤</button></form>
    <div class="dd-chat-foot" id="dd-chat-status">Toque no microfone para falar. Beto responde em voz alta pelo aparelho.</div>
  </section>
  <button id="dd-support-launch" aria-label="Conversar com Beto, garçom virtual" title="Precisa de ajuda? Converse com o Beto.">
    <svg class="dd-bot-svg" viewBox="0 0 140 180" role="img" aria-label="Robô garçom com chapéu, gravata-borboleta, bigode e bandeja">
      <ellipse cx="70" cy="168" rx="34" ry="6" fill="#183747" opacity=".17"/>
      <path d="M40 30 Q36 9 54 8 Q70 -1 86 8 Q104 10 100 30Z" fill="#fff" stroke="#b8c8d0" stroke-width="3"/>
      <path d="M35 31 Q70 25 105 31 L103 38 Q70 44 37 38Z" fill="#f7fafb" stroke="#aebfc8" stroke-width="3"/>
      <path d="M48 39 Q70 29 92 39 L96 48 L44 48Z" fill="#e96c32"/>
      <rect x="34" y="42" width="72" height="61" rx="22" fill="#f7fbfd" stroke="#9eb2bd" stroke-width="3"/>
      <rect x="43" y="54" width="54" height="28" rx="13" fill="#173747"/>
      <ellipse class="dd-eye" cx="57" cy="67" rx="4" ry="5" fill="#68e7ff"/><ellipse class="dd-eye" cx="83" cy="67" rx="4" ry="5" fill="#68e7ff"/>
      <path d="M57 87 Q70 95 83 87" fill="none" stroke="#e96c32" stroke-width="3" stroke-linecap="round"/>
      <path class="dd-mouth" d="M62 88 Q70 92 78 88" fill="none" stroke="#e96c32" stroke-width="3" stroke-linecap="round"/>
      <path d="M57 82 Q64 77 70 83 Q76 77 83 82 Q78 91 70 86 Q62 91 57 82Z" fill="#26323a"/>
      <path d="M64 102 L76 102 L81 112 L70 120 L59 112Z" fill="#e23c48" stroke="#a82430" stroke-width="2"/>
      <path d="M47 107 L93 107 L101 151 Q70 162 39 151Z" fill="#183b4b" stroke="#102c3a" stroke-width="3"/>
      <path d="M51 111 L89 111 L82 151 L58 151Z" fill="#fff" opacity=".95"/>
      <path d="M64 114 L76 114 L72 144 L68 144Z" fill="#e23c48"/>
      <path d="M34 112 L17 130 L12 126 L27 105" fill="none" stroke="#f4f8fa" stroke-width="10" stroke-linecap="round"/>
      <path d="M17 130 L10 136" fill="none" stroke="#9eb2bd" stroke-width="9" stroke-linecap="round"/>
      <path class="dd-bot-arm dd-arm-right" d="M101 108 Q117 112 119 128" fill="none" stroke="#f4f8fa" stroke-width="11" stroke-linecap="round"/>
      <path d="M119 128 Q126 131 128 125" fill="none" stroke="#9eb2bd" stroke-width="9" stroke-linecap="round"/>
      <path d="M88 121 Q111 115 130 122 L132 128 Q110 134 87 129Z" fill="#c9d5da" stroke="#8298a3" stroke-width="3"/>
      <path d="M96 119 Q106 108 116 118" fill="none" stroke="#f0a43a" stroke-width="4" stroke-linecap="round"/>
      <circle cx="105" cy="113" r="5" fill="#f4c24d"/><circle cx="117" cy="115" r="4" fill="#f4c24d"/>
      <path d="M52 151 L48 164 L63 164 L67 153 M74 153 L78 164 L93 164 L88 151" fill="#e9eff2" stroke="#9eb2bd" stroke-width="3" stroke-linejoin="round"/>
      <path d="M44 164 Q55 159 66 164 L66 170 L42 170Z M74 164 Q85 159 96 164 L98 170 L74 170Z" fill="#263b46"/>
    </svg><div class="dd-bot-shadow"></div>
  </button>\`;
  document.body.appendChild(root);
  const panel=root.querySelector('#dd-support-panel'),launch=root.querySelector('#dd-support-launch'),form=root.querySelector('#dd-chat-form'),input=root.querySelector('#dd-chat-input'),messages=root.querySelector('#dd-chat-messages'),mic=root.querySelector('#dd-chat-mic'),status=root.querySelector('#dd-chat-status');
  const history=[];let recognition=null,listening=false,busy=false;
  const SpeechRecognition=window.SpeechRecognition||window.webkitSpeechRecognition;
  const canSpeak=!!window.speechSynthesis;
  function openPanel(){panel.classList.add('open');input.focus()}
  function stopListening(){if(recognition&&listening){try{recognition.stop()}catch(_){}}listening=false;mic.classList.remove('active');root.classList.remove('listening')}
  function closePanel(){panel.classList.remove('open');stopListening()}
  launch.addEventListener('click',()=>panel.classList.contains('open')?closePanel():openPanel());
  root.querySelector('#dd-chat-close').addEventListener('click',closePanel);
  function add(text,who){const el=document.createElement('div');el.className='dd-msg '+who;el.textContent=text;messages.appendChild(el);messages.scrollTop=messages.scrollHeight;return el}
  function speak(text){if(!canSpeak)return;window.speechSynthesis.cancel();const utterance=new SpeechSynthesisUtterance(text);utterance.lang='pt-BR';utterance.rate=1;utterance.pitch=1.03;utterance.onstart=()=>root.classList.add('speaking');utterance.onend=()=>root.classList.remove('speaking');utterance.onerror=()=>root.classList.remove('speaking');window.speechSynthesis.speak(utterance)}
  function startListening(){if(!SpeechRecognition){status.textContent='Seu navegador não oferece reconhecimento de voz. Você ainda pode digitar sua dúvida.';return}if(listening){stopListening();return}recognition=new SpeechRecognition();recognition.lang='pt-BR';recognition.interimResults=false;recognition.continuous=false;recognition.maxAlternatives=1;recognition.onstart=()=>{listening=true;mic.classList.add('active');root.classList.add('listening');status.textContent='Estou ouvindo. Pode falar agora…'};recognition.onresult=e=>{const said=e.results?.[0]?.[0]?.transcript||'';input.value=said;if(said.trim())form.requestSubmit()};recognition.onerror=e=>{status.textContent=e.error==='not-allowed'?'Permita o acesso ao microfone nas configurações do navegador.':'Não consegui ouvir. Toque no microfone e tente novamente.';stopListening()};recognition.onend=()=>{listening=false;mic.classList.remove('active');root.classList.remove('listening');if(status.textContent==='Estou ouvindo. Pode falar agora…')status.textContent='Toque no microfone para falar.'};try{recognition.start()}catch(_){status.textContent='Não foi possível iniciar o microfone. Tente novamente.'}}
  mic.addEventListener('click',startListening);
  form.addEventListener('submit',async e=>{e.preventDefault();const message=input.value.trim();if(!message||busy)return;stopListening();add(message,'user');input.value='';const waiting=add('O Beto está preparando a resposta…','bot');history.push({role:'user',content:message});busy=true;root.classList.add('thinking');root.querySelector('#dd-chat-send').disabled=true;status.textContent='Consultando o atendimento inteligente…';try{const response=await fetch(API,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message,page:location.pathname,messages:history.slice(-10)})});const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||'Atendimento temporariamente indisponível.');const reply=String(data.reply||'Não consegui formular uma resposta. Tente novamente.');waiting.textContent=reply;history.push({role:'assistant',content:reply});speak(reply);status.textContent=canSpeak?'Resposta falada pelo áudio do seu aparelho.':'Resposta exibida na conversa.'}catch(error){waiting.textContent=error.message||'Não consegui conectar ao atendimento agora.';status.textContent='Tente novamente em instantes.'}finally{busy=false;root.classList.remove('thinking');root.querySelector('#dd-chat-send').disabled=false;messages.scrollTop=messages.scrollHeight}});
  if(!SpeechRecognition)mic.title='Reconhecimento de voz não disponível neste navegador';
})();