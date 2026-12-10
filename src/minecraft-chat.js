'use strict';

const palette = [
  'black', 'dark_blue', 'dark_green', 'dark_aqua', 'dark_red', 'dark_purple', 'gold', 'gray',
  'dark_gray', 'blue', 'green', 'aqua', 'red', 'light_purple', 'yellow', 'white',
];
const flags = { obfuscated: 'k', bold: 'l', strikethrough: 'm', underlined: 'n', italic: 'o' };
const legacyCode = /§(?:#[a-f0-9]{6}|x(?:§[a-f0-9]){6}|[0-9a-fk-or])/gi;

function formatMinecraftChat(component, language = {}) {
  let text = '';
  let styled = '';
  let visits = 0;

  function push(value, style) {
    const raw = String(value);
    const plain = raw.replace(legacyCode, '');
    if (!plain) return;
    const color = typeof style.color === 'string' && style.color.toLowerCase();
    const index = palette.indexOf(color);
    const prefix = index >= 0 ? '§' + index.toString(16) : /^#[a-f0-9]{6}$/.test(color) ? '§' + color : '';
    text += plain;
    styled += '§r' + prefix + Object.entries(flags).filter(([flag]) => style[flag] === true).map(([,code]) => '§' + code).join('') + raw;
  }

  function visit(node, parent = {}, depth = 0) {
    if (++visits > 512 || depth > 16 || text.length >= 4096 || node == null) return;
    if (Array.isArray(node)) {
      const [root, ...rest] = node;
      visit(root, parent, depth + 1);
      const style = readStyle(root, parent);
      for (const child of rest) visit(child, style, depth + 1);
      return;
    }
    if (typeof node !== 'object') return push(node, parent);
    const style = readStyle(node, parent);
    const literal = node.text ?? node[''];
    if (typeof literal === 'string' || typeof literal === 'number') push(literal, style);
    else if (typeof node.translate === 'string') {
      const template = Object.hasOwn(language, node.translate) ? language[node.translate] : node.fallback ?? node.translate;
      let index = 0;
      for (const piece of template.split(/(%\d+\$s|%s|%%)/)) {
        if (piece === '%%') push('%', style);
        else if (piece === '%s') visit(node.with?.[index++], style, depth + 1);
        else if (/^%\d+\$s$/.test(piece)) visit(node.with?.[Number(piece.slice(1, -2)) - 1], style, depth + 1);
        else push(piece, style);
      }
    } else push(node.selector ?? node.keybind ?? node.score?.value ?? '', style);
    if (Array.isArray(node.extra)) for (const child of node.extra) visit(child, style, depth + 1);
  }

  visit(component);
  return { text, styled };
}

function readStyle(node, parent) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return parent;
  const style = node.color === 'reset' ? {} : { ...parent };
  if (typeof node.color === 'string' && node.color !== 'reset') style.color = node.color;
  for (const flag of Object.keys(flags)) if (typeof node[flag] === 'boolean') style[flag] = node[flag];
  return style;
}

const gokilHosts = new Set(['play.gokilcraft.club', 'gracia.gokilcraft.club', 'gokilcraft.club']);
const publicMessageKeys = new Set([
  'chat.type.text', 'chat.type.announcement', 'multiplayer.player.joined',
  'multiplayer.player.left', 'chat.type.advancement.task',
  'chat.type.advancement.goal', 'chat.type.advancement.challenge',
]);
const gokilPublicFormats = [
  /^\[GC\] \[[-\w ]{1,24}\] [^\r\n:]+: [^\r\n]+$/,
  /^(?:\uF100 +(?:\[[\w-]{1,24}\] +){1,2})?\.?\w{1,16} +[\uE500-\uE50F]\u27A5 +[^\r\n]+$/u,
  /^\[ClearLag\] (?:Warning Ground items will be removed|Removed \d+ Entities!)/,
  /^\[Vote\] Thanks \w{1,16} for voting on /,
  /^\[Auction\] \.?\w{1,16} is selling .+ for /,
  /^\[Bounty\] (?:There is a |WANTED \.?\w{1,16} placed a )\$/,
  /^\[Server\] [^\r\n]+$/,
  /^\.?\w{1,16} (?:joined the game|left the game|has (?:made the advancement|reached the goal|completed the challenge) \[[^\r\n]+\])$/,
];

function isPublicMinecraftChat(host, text, component) {
  if (typeof text !== 'string' || text.includes('[disembunyikan]')) return false;
  if (publicMessageKeys.has(component?.translate)) return true;
  return gokilHosts.has(String(host).toLowerCase()) &&
    gokilPublicFormats.some(pattern => pattern.test(text.trim()));
}

module.exports = { formatMinecraftChat, isPublicMinecraftChat };
