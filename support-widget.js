(() => {
  if (document.getElementById('dd-support-root')) return;
  const API = 'https://vianabar-delivery.onrender.com/api/support-bot';
  const css = document.createElement('style');
  css.textContent = `
  #dd-support-root{position:fixed;right:12px;bottom:12px;z-index:2147483000;font-family:Inter,Arial,sans-serif;color:#20303c}
  #dd-support-launch{width:66px;height:84px;border:0;background:transparent;padding:0;cursor:pointer;filter:drop-shadow(0 9px 12px #142b3b35);animation:ddFloat 3.2s ease-in-out infinite}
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
  .dd-chat-tools{display:flex;align-items:center;justify-content:center;gap:10px;padding:14px;border-top:1px solid #e8eef0;background:#fff}
  .dd-tool-btn{border:0;min-width:58px;height:58px;border-radius:50%;background:#183e50;color:white;font-size:25px;cursor:pointer;box-shadow:0 4px 12px #183e5030}
  #dd-chat-mic.active{background:#d62f42;animation:ddPulse 1s infinite}
  #dd-chat-mic:disabled{opacity:.45;cursor:wait}
  .dd-chat-foot{font-size:12px;color:#52636d;text-align:center;padding:0 13px 12px;background:#fff;min-height:32px}
  @keyframes ddFloat{0%,100%{transform:translateY(0) rotate(-1deg)}50%{transform:translateY(-8px) rotate(1deg)}}
  @keyframes ddWave{from{transform:rotate(-12deg)}to{transform:rotate(24deg)}}@keyframes ddTalk{from{transform:scaleY(.5)}to{transform:scaleY(1.6)}}
  @keyframes ddThink{from{opacity:.45}to{opacity:1}}@keyframes ddPulse{50%{box-shadow:0 0 0 7px #d62f4230}}
  @media(max-width:600px){#dd-support-root{right:7px;bottom:8px}#dd-support-launch{width:58px;height:74px}#dd-support-panel{right:0;bottom:132px;width:calc(100vw - 16px);height:min(490px,calc(100dvh - 155px))}}
  @media(prefers-reduced-motion:reduce){#dd-support-launch,.dd-tool-btn{animation:none!important}}
  `;
  document.head.appendChild(css);
  const root=document.createElement('div');root.id='dd-support-root';
  root.innerHTML=`
  <section id="dd-support-panel" aria-label="Atendimento do Delivery Day">
    <header class="dd-chat-head"><div class="dd-head-icon">🍽️</div><div class="dd-head-copy">Beto, seu garçom virtual<small>Estou aqui para ajudar você</small></div><button id="dd-chat-close" aria-label="Fechar">×</button></header>
    <div id="dd-chat-messages" aria-live="polite"><div class="dd-msg bot">Olá! Eu sou o Beto. Toque no microfone e fale comigo. Vou ouvir e responder usando a voz deste aparelho.</div></div>
    <div class="dd-chat-tools"><button class="dd-tool-btn" id="dd-chat-mic" type="button" aria-label="Começar conversa por voz" title="Começar conversa por voz">🎙</button></div>
    <div class="dd-chat-foot" id="dd-chat-status">Conversa por voz: toque no microfone e fale. Não precisa digitar.</div>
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
  </button>`;
  document.body.appendChild(root);
  const panel=root.querySelector('#dd-support-panel'),launch=root.querySelector('#dd-support-launch'),messages=root.querySelector('#dd-chat-messages'),mic=root.querySelector('#dd-chat-mic'),status=root.querySelector('#dd-chat-status');
  const history=[];let recognition=null,listening=false,busy=false,conversationStarted=false;
  const SpeechRecognition=window.SpeechRecognition||window.webkitSpeechRecognition;
  const canSpeak=!!window.speechSynthesis;
  function openPanel(){panel.classList.add('open')}
  function stopListening(){if(recognition&&listening){try{recognition.stop()}catch(_){}}listening=false;mic.classList.remove('active');root.classList.remove('listening')}
  function closePanel(){panel.classList.remove('open');stopListening();conversationStarted=false;if(canSpeak)window.speechSynthesis.cancel()}
  launch.addEventListener('click',()=>{if(panel.classList.contains('open'))closePanel();else{openPanel();beginConversation() }});
  root.querySelector('#dd-chat-close').addEventListener('click',closePanel);
  function add(text,who){const el=document.createElement('div');el.className='dd-msg '+who;el.textContent=text;messages.appendChild(el);messages.scrollTop=messages.scrollHeight;return el}
  function speak(text,onDone){if(!canSpeak){status.textContent='Este aparelho não disponibilizou a voz do navegador.';if(onDone)onDone();return}window.speechSynthesis.cancel();const utterance=new SpeechSynthesisUtterance(text);utterance.lang='pt-BR';utterance.rate=.98;utterance.pitch=1.02;utterance.onstart=()=>root.classList.add('speaking');utterance.onend=()=>{root.classList.remove('speaking');if(onDone)onDone()};utterance.onerror=()=>{root.classList.remove('speaking');if(onDone)onDone()};window.speechSynthesis.speak(utterance)}
  function beginConversation(){if(!SpeechRecognition){status.textContent='O navegador não oferece reconhecimento de voz. Abra esta página no Chrome e permita o microfone.';add('Para conversar por voz, use o Google Chrome e permita o acesso ao microfone.','bot');speak('Para conversar comigo por voz, abra esta página no Google Chrome e permita o acesso ao microfone.');return}conversationStarted=true;startListening()}
  function startListening(){if(!conversationStarted||busy||!panel.classList.contains('open')||listening)return;if(!SpeechRecognition){status.textContent='Reconhecimento de voz indisponível neste navegador.';return}recognition=new SpeechRecognition();recognition.lang='pt-BR';recognition.interimResults=false;recognition.continuous=false;recognition.maxAlternatives=1;recognition.onstart=()=>{listening=true;mic.classList.add('active');root.classList.add('listening');status.textContent='Estou ouvindo. Pode falar agora…'};recognition.onresult=e=>{const said=String(e.results?.[0]?.[0]?.transcript||'').trim();if(said)handleSpokenMessage(said)};recognition.onerror=e=>{listening=false;mic.classList.remove('active');root.classList.remove('listening');if(e.error==='not-allowed'||e.error==='service-not-allowed'){status.textContent='Permita o microfone nas configurações do Chrome e toque no microfone novamente.';conversationStarted=false}else if(e.error!=='no-speech'){status.textContent='Não consegui ouvir. Toque no microfone para tentar novamente.'}};recognition.onend=()=>{listening=false;mic.classList.remove('active');root.classList.remove('listening');if(conversationStarted&&!busy&&panel.classList.contains('open'))setTimeout(startListening,450)};try{recognition.start()}catch(_){status.textContent='Toque no microfone novamente para iniciar a conversa.'}}
  async function handleSpokenMessage(message){stopListening();add(message,'user');busy=true;root.classList.add('thinking');mic.disabled=true;status.textContent='Estou pensando na sua pergunta…';history.push({role:'user',content:message});try{const response=await fetch(API,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message,page:location.pathname,messages:history.slice(-10)})});const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||'Atendimento temporariamente indisponível.');const reply=String(data.reply||'Desculpe, não consegui formular uma resposta. Pode repetir?');add(reply,'bot');history.push({role:'assistant',content:reply});status.textContent='Beto está respondendo em voz alta…';speak(reply,()=>{busy=false;root.classList.remove('thinking');mic.disabled=false;if(conversationStarted&&panel.classList.contains('open')){status.textContent='Pode continuar falando. Estou ouvindo…';startListening()}})}catch(error){const msg=error.message||'Não consegui conectar ao atendimento agora.';add(msg,'bot');speak(msg,()=>{busy=false;root.classList.remove('thinking');mic.disabled=false;if(conversationStarted&&panel.classList.contains('open'))startListening()})}}
  mic.addEventListener('click',()=>{if(!SpeechRecognition){beginConversation();return}if(!conversationStarted)conversationStarted=true;if(listening){stopListening();status.textContent='Microfone pausado. Toque para falar novamente.'}else startListening()});
  if(!canSpeak)status.textContent='A voz deste aparelho não está disponível no navegador.';

})();