'use strict';

window.BotMCTransport = (() => {
  const origin = document.querySelector('meta[name="botmc-api-origin"]')?.content || '';
  const url = path => origin && path.startsWith('/') && !path.startsWith('//') ? origin + path : path;
  return {
    split: Boolean(origin),
    url,
    fetch(path, options = {}) {
      return window.fetch(url(path), origin ? { ...options, credentials: 'include' } : options);
    },
    events(path) {
      return new EventSource(url(path), { withCredentials: Boolean(origin) });
    }
  };
})();
