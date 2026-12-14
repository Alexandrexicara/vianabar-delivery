(function () {
    'use strict';
    const area = document.body?.dataset.staffArea;
    if (!['kitchen', 'counter'].includes(area)) return;

    const label = area === 'kitchen' ? 'Cozinha' : 'Balcão';
    const api = '/api/merchant-auth';
    let storeId = new URLSearchParams(window.location.search).get('loja') || '';
    storeId = /^[A-Za-z0-9_-]{1,120}$/.test(storeId) ? storeId : '';
    window.staffStoreId = storeId;
    window.staffAccessEnabled = false;
    window.staffLoggingOut = false;

    const style = document.createElement('style');
    style.textContent = `
      body.staff-locked > :not(#staffAccessGate):not(script) { display:none !important; }
      #staffAccessGate { position:fixed; inset:0; z-index:2147483000; display:flex; align-items:center; justify-content:center; padding:20px; background:#eef2f7; font-family:Arial,sans-serif; }
      #staffAccessGate .staff-card { width:min(440px,100%); box-sizing:border-box; padding:30px; background:white; border-radius:16px; box-shadow:0 12px 40px rgba(0,0,0,.18); }
      #staffAccessGate h1 { margin:0 0 10px; color:#182230; font-size:1.6rem; }
      #staffAccessGate p { line-height:1.5; color:#536171; }
      #staffAccessGate label { display:block; margin:20px 0 8px; font-weight:700; color:#182230; }
      #staffAccessCode { box-sizing:border-box; width:100%; padding:14px; border:1px solid #bcc6d1; border-radius:8px; font-size:1.2rem; letter-spacing:.12em; text-transform:uppercase; }
      #staffAccessSubmit { width:100%; margin-top:14px; padding:14px; border:0; border-radius:8px; background:#1769aa; color:white; font-weight:700; font-size:1rem; cursor:pointer; }
      #staffAccessSubmit:disabled { opacity:.6; cursor:wait; }
      #staffAccessError { min-height:1.4em; color:#a12828 !important; }
      #staffLogoutButton { margin-left:12px; padding:10px 16px; border:0; border-radius:8px; background:#344054; color:white; font-weight:700; cursor:pointer; }
      @media (max-width:480px) { #staffAccessGate .staff-card { padding:22px; } #establishmentHeader { gap:10px; flex-wrap:wrap; } }
    `;
    document.head.appendChild(style);
    document.body.classList.add('staff-locked');

    const gate = document.createElement('div');
    gate.id = 'staffAccessGate';
    gate.innerHTML = `<section class="staff-card" role="dialog" aria-modal="true" aria-labelledby="staffAccessTitle">
      <h1 id="staffAccessTitle">Acesso da ${label}</h1>
      <p>Digite o código específico desta área fornecido pelo administrador. Este acesso não abre o painel administrativo.</p>
      <form id="staffAccessForm" autocomplete="off">
        <label for="staffAccessCode">Código de acesso</label>
        <input id="staffAccessCode" name="code" type="text" maxlength="20" inputmode="text" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" required>
        <button id="staffAccessSubmit" type="submit">Entrar na ${label}</button>
      </form>
      <p id="staffAccessError" role="status" aria-live="polite"></p>
    </section>`;
    document.body.insertBefore(gate, document.body.firstChild);

    const input = gate.querySelector('#staffAccessCode');
    const submit = gate.querySelector('#staffAccessSubmit');
    const error = gate.querySelector('#staffAccessError');
    const form = gate.querySelector('#staffAccessForm');

    function showGate(message) {
        window.staffAccessEnabled = false;
        document.body.classList.add('staff-locked');
        gate.style.display = 'flex';
        error.textContent = message || '';
        if (input) input.focus();
    }
    window.requireStaffCode = function (message) {
        showGate(message || `Sessão da ${label} expirada. Digite novamente o código desta área.`);
    };

    async function readStaffSession() {
        if (!storeId) throw new Error('Este link não identifica a loja. Peça ao administrador o link atualizado desta área.');
        const response = await fetch(`${api}/staff-session?area=${encodeURIComponent(area)}`, {
            credentials: 'include', cache: 'no-store'
        });
        if (!response.ok) throw new Error('Digite o código desta área para continuar.');
        const result = await response.json();
        if (result.area !== area || result.storeId !== storeId) throw new Error('A sessão não corresponde a esta loja e a esta área.');
        return result;
    }

    async function activateStaffArea() {
        try {
            const session = await readStaffSession();
            window.staffStoreId = session.storeId;
            window.staffAccessEnabled = true;
            error.textContent = '';
            gate.style.display = 'none';
            document.body.classList.remove('staff-locked');
            const header = document.getElementById('establishmentHeader');
            if (header && !document.getElementById('staffLogoutButton')) {
                const logout = document.createElement('button');
                logout.id = 'staffLogoutButton';
                logout.type = 'button';
                logout.textContent = 'Sair';
                logout.setAttribute('aria-label', `Sair da área ${label}`);
                logout.addEventListener('click', window.staffLogout);
                header.appendChild(logout);
            }
            if (typeof window.initWebSocket === 'function') window.initWebSocket();
        } catch (e) {
            showGate(e.message || 'Digite o código desta área para continuar.');
        }
    }

    form.addEventListener('submit', async function (event) {
        event.preventDefault();
        if (!storeId) {
            showGate('Este link não identifica a loja. Peça ao administrador o link atualizado desta área.');
            return;
        }
        submit.disabled = true;
        submit.textContent = 'Validando código…';
        error.textContent = '';
        try {
            const response = await fetch(`${api}/staff-login`, {
                method: 'POST', credentials: 'include', cache: 'no-store',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ area, storeId, code: input.value })
            });
            const result = await response.json();
            if (!response.ok || !result.success) throw new Error(result.error || 'Não foi possível validar o código.');
            input.value = '';
            await activateStaffArea();
        } catch (e) {
            showGate(e.message || 'Não foi possível validar o código.');
        } finally {
            submit.disabled = false;
            submit.textContent = `Entrar na ${label}`;
        }
    });

    window.getStaffWebSocketUrl = async function (baseUrl) {
        if (!window.staffAccessEnabled || window.staffLoggingOut) throw new Error('A sessão desta área terminou. Digite novamente o código.');
        const response = await fetch(`${api}/staff-ws-ticket`, {
            method: 'POST', credentials: 'include', cache: 'no-store',
            headers: { 'Content-Type': 'application/json' }, body: '{}'
        });
        const result = await response.json();
        if (!response.ok || !result.success || !result.ticket) {
            showGate(result.error || 'A sessão expirou. Digite novamente o código desta área.');
            throw new Error(result.error || 'Sessão expirada.');
        }
        const base = String(baseUrl).replace(/\/$/, '');
        return `${base}/?staffTicket=${encodeURIComponent(result.ticket)}`;
    };

    window.staffLogout = async function () {
        window.staffLoggingOut = true;
        window.staffAccessEnabled = false;
        try {
            await fetch(`${api}/staff-logout`, { method: 'POST', credentials: 'include', cache: 'no-store' });
        } catch (_) {}
        if (window.ws) {
            const socket = window.ws;
            window.ws = null;
            socket.onclose = null;
            socket.close(1000, 'Staff logout');
        }
        window.location.reload();
    };

    document.addEventListener('DOMContentLoaded', activateStaffArea);
})();
