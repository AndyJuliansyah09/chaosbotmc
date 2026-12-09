'use strict';

window.renderMinecraftChat = (element, { text, styled }) => {
  if (!styled && !/[§]|\[CHAOS\]/i.test(text || '')) { element.textContent = text; return; }
  const colors = [
    '#000000', '#0000aa', '#00aa00', '#00aaaa', '#aa0000', '#aa00aa', '#ffaa00', '#aaaaaa',
    '#555555', '#5555ff', '#55ff55', '#55ffff', '#ff5555', '#ff55ff', '#ffff55', '#ffffff',
  ];
  let style = {};
  for (const chunk of (styled || text).split(/(§(?:#[a-f0-9]{6}|x(?:§[a-f0-9]){6}|[0-9a-fk-or]))/gi)) {
    if (!chunk) continue;
    if (chunk.startsWith('§') && /^§(?:#[a-f0-9]{6}|x(?:§[a-f0-9]){6}|[0-9a-fk-or])$/i.test(chunk)) {
      const code = chunk.slice(1).toLowerCase();
      if (code === 'r') style = {};
      else if (/^[0-9a-f]$/.test(code)) style = { color: colors[parseInt(code, 16)] };
      else if (code.startsWith('#') || code.startsWith('x')) style = { color: code.replace(/^x/, '#').replaceAll('§', '') };
      else if (code === 'l') style.fontWeight = 'bold';
      else if (code === 'o') style.fontStyle = 'italic';
      else if (code === 'm' || code === 'n') style.textDecoration = [style.textDecoration, code === 'm' ? 'line-through' : 'underline'].filter(Boolean).join(' ');
    } else {
      const uncolored = !style.color || style.color.toLowerCase() === '#ffffff';
      const parts = uncolored ? chunk.split(/(\[CHAOS\])/gi) : [chunk];
      for (const part of parts) {
        if (!part) continue;
        const span = document.createElement('span');
        Object.assign(span.style, style);
        if (uncolored && /^\[CHAOS\]$/i.test(part)) span.style.color = '#ff5555';
        span.textContent = part;
        element.append(span);
      }
    }
  }
};
