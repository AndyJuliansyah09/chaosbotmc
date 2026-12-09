'use strict';

window.attachViewerPanels = (socket, pause) => {
  const find = (id) => document.getElementById(id);
  const form = find('viewer-chat-form');
  const input = form.elements.text;
  const chatStatus = find('viewer-chat-status');
  const messages = find('viewer-messages');
  const dialog = find('viewer-container');
  const slots = find('viewer-container-slots');
  const status = find('viewer-container-status');
  let current;

  function toggleChat(open) {
    if (open && (dialog.open || !socket.connected)) return;
    form.hidden = !open;
    if (open) { pause(); input.focus(); }
    else input.blur();
  }

  find('viewer-chat-toggle').onclick = () => toggleChat(form.hidden);
  document.addEventListener('keydown', (event) => {
    if (event.code === 'KeyT' && form.hidden && !dialog.open && !event.ctrlKey && !event.metaKey && !event.altKey &&
        !event.target.matches?.('input, textarea, select, [contenteditable]')) {
      event.preventDefault();
      toggleChat(true);
    }
    if (event.code === 'Escape' && !form.hidden) {
      event.preventDefault();
      toggleChat(false);
    }
  });
  form.onsubmit = (event) => {
    event.preventDefault();
    const value = input.value.trim();
    if (!value || !socket.connected || input.readOnly) return;
    input.readOnly = true;
    chatStatus.textContent = '';
    socket.timeout(4000).emit('viewer:chat', value, (error, result) => {
      input.readOnly = false;
      if (!error && result?.ok) {
        input.value = '';
        toggleChat(false);
      } else chatStatus.textContent = result?.error || 'Pengiriman chat gagal.';
    });
  };

  socket.on('viewer:messages', (entries) => {
    messages.replaceChildren();
    for (const entry of entries) {
      const line = document.createElement('div');
      window.renderMinecraftChat(line, entry);
      messages.append(line);
    }
    messages.scrollTop = messages.scrollHeight;
  });

  function close() {
    if (current && socket.connected) socket.emit('control:windowClose', current.id);
    current = null;
    if (dialog.open) dialog.close();
  }
  dialog.addEventListener('cancel', (event) => { event.preventDefault(); close(); });
  find('viewer-container-close').onclick = close;

  socket.on('control:window', (data) => {
    if (!data) { current = null; if (dialog.open) dialog.close(); return; }
    if (!dialog.open) {
      toggleChat(false);
      dialog.showModal();
      pause();
    }
    const focused = document.activeElement?.dataset.slot;
    current = data;
    find('viewer-container-title').textContent = data.title;
    slots.replaceChildren();
    status.textContent = data.cursor ? 'Di kursor: ' + data.cursor.title + ' ×' + data.cursor.count : '';
    for (const [label, start, end] of [['Container', 0, data.split], ['Inventori bot', data.split, data.items.length]]) {
      const heading = document.createElement('h3');
      heading.textContent = label;
      const grid = document.createElement('div');
      grid.className = 'viewer-slot-grid';
      slots.append(heading, grid);
      for (let index = start; index < end; index++) {
        const item = data.items[index];
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.slot = index;
        button.className = 'hud-slot';
        button.setAttribute('aria-label', (item?.title || 'Kosong') + ', slot ' + (index + 1));
        if (item?.icon) {
          const icon = document.createElement('img');
          icon.src = item.icon;
          icon.alt = '';
          button.append(icon);
        } else button.textContent = item?.title?.slice(0, 3) || '';
        if (item?.count > 1) {
          const count = document.createElement('span');
          count.className = 'hud-count';
          count.textContent = item.count;
          button.append(count);
        }
        const click = (event, mouse) => {
          event.preventDefault();
          socket.timeout(4000).emit('control:windowClick', data.id, index, mouse, event.shiftKey, (error, result) => {
            if (current?.id === data.id && (error || result?.error)) status.textContent = result?.error || 'Item gagal dipindahkan.';
          });
        };
        button.onclick = (event) => click(event, 0);
        button.oncontextmenu = (event) => click(event, 1);
        grid.append(button);
        if (focused === String(index)) button.focus();
      }
    }
  });
  socket.on('disconnect', () => { close(); toggleChat(false); });
  return { active: () => dialog.open || !form.hidden };
};
