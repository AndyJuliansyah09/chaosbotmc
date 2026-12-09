'use strict';

const host = 'play.gokilcraft.club';
const validName = name => /^[A-Za-z0-9_]{1,16}$/.test(name);
let current = null, expires = 0, pending = null, stale = false;
const history = [], logs = [];

async function poll() {
  try {
    const res = await fetch('https://api.mcsrvstat.us/3/' + host, {signal: AbortSignal.timeout(4500)});
    if (!res.ok) throw Error('status ' + res.status);
    const data = await res.json();
    if (typeof data.online !== 'boolean') throw Error('invalid status');
    const count = Number.isInteger(data.players?.online) ? data.players.online : null;
    const ts = (data.debug?.cachetime * 1000) || Date.now();
    const names = (data.players?.list || []).map(p => typeof p === 'string' ? p : p.name).filter(validName);
    if (!current || current.online !== data.online || current.count !== count) {
      logs.unshift({ ts, text: data.online ? 'Server online' + (count == null ? '.' : ' · ' + count + ' pemain.') : 'Server offline.' });
      if (logs.length > 40) logs.pop();
    }
    if (data.online && count !== null && ts !== history.at(-1)?.ts) {
      history.push({ts,count});
      if (history.length > 48) history.shift();
    }
    current = {online:data.online, count, max:data.players?.max ?? null, names, ts};
    stale = false;
    expires = Date.now() + Math.max(60000, Math.min(300000, (data.debug?.cacheexpire * 1000 || 0) - Date.now()));
  } catch {
    stale = true;
    expires = Date.now() + 30000;
  }
}

module.exports = async function serverHome(bots) {
  if (Date.now() >= expires) {
    pending ||= poll().finally(() => { pending = null; });
    await pending;
  }
  const names = new Set(current?.names || []), team = new Map();
  for (const bot of bots) {
    if (![host,'gracia.gokilcraft.club','gokilcraft.club'].includes(String(bot.server?.host).toLowerCase())) continue;
    const live = bot.session?.bot;
    if (!live?.entity) continue;
    for (const name of Object.keys(live.players || {})) {
      if (!validName(name)) continue;
      names.add(name);
      const group = live.teamMap?.[name]?.name;
      if (group) team.set(name, group);
    }
  }
  return {online:current?.online ?? null, count:current?.count ?? null, max:current?.max ?? null, ts:current?.ts ?? null,
    stale, players:[...names].sort(), team:[...team], history, logs};
};

