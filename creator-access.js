(function () {
  'use strict';
  if (window.__creatorAccessInstalled) return;
  window.__creatorAccessInstalled = true;

  function creatorContext() {
    const token = sessionStorage.getItem('creatorSessionToken') || '';
    let establishment = {};
    try { establishment = JSON.parse(localStorage.getItem('establishmentData') || '{}'); } catch (_) {}
    const storeId = String(
      establishment.storeId || establishment.uniqueId ||
      new URLSearchParams(location.search).get('loja') || 'main'
    ).trim();
    return { token, storeId: /^[a-zA-Z0-9_-]{1,120}$/.test(storeId) ? storeId : 'main' };
  }

  const originalFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    const context = creatorContext();
    if (!context.token) return originalFetch(input, init);

    let parsedUrl;
    try {
      parsedUrl = new URL(typeof input === 'string' ? input : input.url, location.href);
    } catch (_) {
      return originalFetch(input, init);
    }

    // O token do criador só é enviado às rotas da API do próprio Delivery Day.
    const isBackendOrigin =
      parsedUrl.origin === location.origin ||
      parsedUrl.origin === 'https://vianabar-delivery.onrender.com';
    const isProtectedApi =
      /^\/api\/(?:merchant-auth|merchant-settings|products)(?:\/|$)/i.test(parsedUrl.pathname) ||
      /^\/(?:mercadopago|woovi)(?:\/|$)/i.test(parsedUrl.pathname);

    if (!isBackendOrigin || !isProtectedApi) return originalFetch(input, init);

    const options = Object.assign({}, init || {});
    const headers = new Headers(options.headers || (input instanceof Request ? input.headers : undefined));
    headers.set('Authorization', 'Bearer ' + context.token);
    headers.set('X-Creator-Store-Id', context.storeId);
    options.headers = headers;
    return originalFetch(input, options);
  };

  window.creatorAccess = {
    active: function () { return Boolean(creatorContext().token); },
    storeId: function () { return creatorContext().storeId; },
    token: function () { return creatorContext().token; }
  };
})();
