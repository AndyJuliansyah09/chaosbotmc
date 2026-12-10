'use strict';

const { createHash } = require('node:crypto');
const { isPublicMinecraftChat } = require('./minecraft-chat');

const pageSize = 40;
const compare = (a, b) => b.ts - a.ts || b.id.localeCompare(a.id);

function chatMessage({ ts, text, styled, me }) {
  const id = createHash('sha256').update(JSON.stringify([ts, text, styled, !!me])).digest('hex').slice(0, 24);
  return { id, ts, text, styled, ...(me ? { me:true } : {}) };
}

function isVisible(entry, bot, publicOnly, saved) {
  if (!publicOnly) return true;
  return !entry.me && (entry.publicChat === true || (saved && isPublicMinecraftChat(bot.server?.host, entry.text)));
}

module.exports = function createChatFeed(store, hub) {
  const subscribers = new Map();

  function write(res, event, data) {
    if (res.writableLength > 2e6) return res.destroy();
    return res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n');
  }

  hub.on('event', entry => {
    if (entry.type !== 'chat' && entry.type !== 'sent') return;
    for (const [res, sub] of subscribers) {
      if (entry.bot !== sub.bot.name) continue;
      if (!sub.canRead()) res.end();
      else if (isVisible(entry, sub.bot, sub.publicOnly, false)) write(res, 'chat', chatMessage(entry));
    }
  });

  function stream(res, headers, bot, publicOnly, canRead) {
    res.writeHead(200, headers({
      'Content-Type':'text/event-stream',
      'X-Accel-Buffering':'no',
    }));
    res.write('retry: 2000\n\n');
    subscribers.set(res, { bot, publicOnly, canRead });
    const timer = setInterval(() => {
      if (!canRead()) return res.end();
      res.write(': ping\n\n');
    }, 15000);
    timer.unref();
    res.once('close', () => { clearInterval(timer); subscribers.delete(res); });
  }

  async function page(bot, publicOnly, before) {
    const cursor = before && /^(\d{13})-([a-f0-9]{24})$/.exec(before);
    if (before && !cursor) return null;
    const edge = cursor ? { ts:Number(cursor[1]), id:cursor[2] } : null;
    const records = new Map();
    function add(entry, saved = false) {
      if (!Number.isFinite(entry.ts) || !isVisible(entry, bot, publicOnly, saved)) return;
      const message = chatMessage(entry);
      if (edge && compare(message, edge) <= 0) return;
      records.set(message.id, message);
      if (records.size > pageSize * 2) {
        for (const old of [...records.values()].sort(compare).slice(pageSize + 1)) records.delete(old.id);
      }
    }
    for (const entry of bot.chatBuf) add(entry);
    const day = edge ? store.dayStr(new Date(edge.ts)) : store.dayStr();
    for (const date of store.listDays().filter(value => value <= day)) {
      for await (const entry of store.readChatDay(date, bot.name)) add(entry, true);
      if (records.size > pageSize) break;
    }
    const sorted = [...records.values()].sort(compare);
    const messages = sorted.slice(0, pageSize).reverse();
    const first = messages[0];
    return { messages, next:sorted.length > pageSize ? first.ts + '-' + first.id : null };
  }

  return { page, stream };
};
