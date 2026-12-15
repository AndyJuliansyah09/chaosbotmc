'use strict';

function createMemberChat(output, olderButton, status) {
  let current;
  const timeFormat = new Intl.DateTimeFormat('id-ID', { dateStyle:'short', timeStyle:'medium' });

  function render(messages) {
    const fragment = document.createDocumentFragment();
    for (const message of messages) {
      const row = append(fragment, 'div', '');
      row.className = message.me ? 'chat-entry own' : 'chat-entry';
      row.dataset.messageId = message.id;
      const time = append(row, 'time', timeFormat.format(message.ts));
      time.dateTime = new Date(message.ts).toISOString();
      renderMinecraftChat(append(row, 'span', ''), message);
    }
    return fragment;
  }

  function merge(state, messages, older = false) {
    const known = new Set(state.ids);
    const fresh = messages.filter(message => {
      if (known.has(message.id)) return false;
      known.add(message.id);
      return true;
    });
    if (!fresh.length) return;
    const previousHeight = output.scrollHeight;
    const nearBottom = !state.ids.size || previousHeight - output.scrollTop - output.clientHeight < 36;
    const anchor = output.firstElementChild;
    if (!state.ids.size) output.replaceChildren();
    if (older) {
      output.prepend(render(fresh));
      if (anchor) output.scrollTop += output.scrollHeight - previousHeight;
    } else {
      output.append(render(fresh));
      if (nearBottom) output.scrollTop = output.scrollHeight;
    }
    state.ids = known;
  }

  async function fetchPage(state, older = false) {
    if (state.loading || (older && !state.next)) return;
    state.loading = true;
    olderButton.disabled = true;
    try {
      const url = state.url + (older ? '&before=' + encodeURIComponent(state.next) : '');
      const response = await BotMCTransport.fetch(url, { signal:state.controller.signal });
      if (!response.ok) throw new Error('Riwayat chat belum bisa dimuat.');
      const page = await response.json();
      if (state !== current || state.controller.signal.aborted) return;
      const firstPage = !state.loaded;
      if (older || firstPage) state.next = page.next;
      state.loaded = true;
      if (firstPage) {
        for (const message of state.pending) {
          if (!page.messages.some(item => item.id === message.id)) page.messages.push(message);
        }
        page.messages.sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id));
        state.pending = [];
      }
      merge(state, page.messages, older);
      if (!state.ids.size) append(output, 'p', 'Belum ada pesan dari bot ini.');
      olderButton.hidden = !state.next;
      status.textContent = '';
    } catch (error) {
      if (state !== current || state.controller.signal.aborted) return;
      status.textContent = error.message;
      if (!state.loaded && state.pending.length) {
        merge(state, state.pending);
        state.pending = [];
        state.loaded = true;
      }
    } finally {
      if (state === current) olderButton.disabled = false;
      state.loading = false;
    }
  }

  function select(name, guest) {
    if (current?.name === name) return;
    current?.stream?.close();
    current?.controller.abort();
    output.replaceChildren();
    olderButton.hidden = true;
    status.textContent = '';
    if (!name) {
      current = null;
      append(output, 'p', 'Belum ada bot untuk chat.');
      return;
    }
    const endpoint = guest ? '/api/member/public-chat' : '/api/member/chat';
    const url = endpoint + '?bot=' + encodeURIComponent(name) + '&page=1';
    const state = current = { name, url, ids:new Set(), pending:[], controller:new AbortController() };
    const stream = state.stream = BotMCTransport.events(url + '&stream=1');
    stream.addEventListener('chat', event => {
      if (state !== current) return;
      const message = JSON.parse(event.data);
      if (!state.loaded) state.pending.push(message);
      else merge(state, [message]);
    });
    stream.onopen = () => {
      if (state === current) fetchPage(state);
    };
    fetchPage(state);
  }

  const loadOlder = () => { if (current?.next) fetchPage(current, true); };
  olderButton.onclick = loadOlder;
  output.addEventListener('scroll', () => {
    if (output.scrollTop <= 24 && output.scrollHeight > output.clientHeight) loadOlder();
  });
  window.addEventListener('pagehide', () => {
    current?.stream?.close();
    current?.controller.abort();
    current = null;
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted && byId('chatBot').value) select(byId('chatBot').value, document.body.dataset.guest === 'true');
  });
  return { select };
}
