'use strict';
const { formatMinecraftChat } = require('./minecraft-chat');
const validName = (name) => typeof name === 'string' && /^\.?[A-Za-z0-9_]{1,16}$/.test(name);
const wib = (ts) => new Date(ts + 7 * 3600000).toISOString().slice(0, 19).replace('T', ' ') + ' WIB';
const duration = (ms) =>
  Math.floor(ms / 3600000) + 'j ' + (Math.floor(ms / 60000) % 60) + 'm ' + (Math.floor(ms / 1000) % 60) + 'd';
function liveBot(instance, now = Date.now()) {
  const s = instance.session;
  if (
    !s?.booted ||
    s.dead ||
    !s.bot?.entity?.position ||
    s.changingWorld ||
    (s.packetAt && now - s.packetAt > 20000)
  )
    return;
  return s.bot;
}
function observerState(i, now = Date.now()) {
  const s = i.session;
  if (s?.packetAt && s.booted && !s.dead && now - s.packetAt > 20000) return 'stale';
  if (s?.changingWorld) return 'transition';
  if (liveBot(i, now))
    return i.server?.observe === false ? 'unmonitored' : s.stayInLobby ? 'lobby' : s.worldName || 'unknown';
  return s && !s.dead ? 'login' : i.state;
}
function bindWorld(s) {
  const bot = s.bot,
    rules = s.inst.server.worlds || {};
  const chunks = new Set();
  const staleEntities = new WeakSet();
  bot.elyColumn = (x, z) => (chunks.has(x + ',' + z) ? bot.world?.getColumn(x, z) : undefined);
  bot.elyFresh = (e) => !staleEntities.has(e);
  const invalidate = () => {
    chunks.clear();
    for (const e of Object.values(bot.entities || {})) if (e && e !== bot.entity) staleEntities.add(e);
  };
  bot._client.on('map_chunk', (p) => chunks.add(p.x + ',' + p.z));
  bot._client.on('unload_chunk', (p) => chunks.delete(p.chunkX + ',' + p.chunkZ));
  s.worldName = 'unknown';
  s.packetAt = Date.now();
  function transition(packet) {
    s.worldEpoch = (s.worldEpoch || 0) + 1;
    s.changingWorld = true;
    invalidate();
    const raw = packet.worldState?.name ?? packet.worldState?.worldName ?? packet.worldName;
    const matched = ['survival', 'resource', 'spawn', 'lobby'].filter(
      (k) => typeof raw === 'string' && Array.isArray(rules[k]?.ids) && rules[k].ids.includes(raw),
    );
    s.worldName = matched.length === 1 ? matched[0] : 'unknown';
    if (s.inst.cfg?.ely)
      s.inst.log?.('Identitas world', String(raw ?? 'tidak tersedia').slice(0, 100), '→', s.worldName);
    s.worldChangedAt = Date.now();
  }
  bot._client.on('packet', () => {
    s.packetAt = Date.now();
  });
  for (const event of ['login', 'respawn']) bot._client.prependListener(event, transition);
  bot.on('spawn', () => {
    s.changingWorld = false;
  });
  bot.on('message', (component, pos, sender) => {
    if (pos !== 'system' || sender) return;
    const text = formatMinecraftChat(
      (component.unsigned || component).json,
      bot.registry?.language,
    ).text.trim();
    const keys = ['survival', 'resource', 'spawn', 'lobby'].filter(
      (k) => text && rules[k]?.confirmation === text,
    );
    const key = keys.length === 1 ? keys[0] : null;
    if (key && key !== s.worldName) {
      if (s.worldName !== 'unknown') invalidate();
      s.worldName = key;
      s.worldEpoch = (s.worldEpoch || 0) + 1;
      s.worldChangedAt = Date.now();
    }
  });
}
function parseDeath(component, position, language, sender, templates = []) {
  if (position !== 'system' || sender || !component) return;
  const root = (component.unsigned || component).json;
  const plain = (v) => formatMinecraftChat(v, language).text.trim();
  const text = plain(root);
  if (!text || /[\r\n]/.test(text) || /^chat\./.test(root?.translate)) return;
  const translated = /^death\.(attack|fell)\./.test(root?.translate);
  let name = translated
    ? plain(root.with?.[0])
    : /^(?:\[Death\]\s*)?☠\uFE0F?\s+(\.?[A-Za-z0-9_]{1,16})\s+[^:\s].*$/iu.exec(text)?.[1];
  if (!name && Array.isArray(templates)) {
    for (const pattern of templates) {
      if (typeof pattern !== 'string') continue;
      const [left, right, extra] = pattern.split('{player}');
      if (
        right === undefined ||
        extra !== undefined ||
        !(left || right) ||
        !text.startsWith(left) ||
        !text.endsWith(right)
      )
        continue;
      const raw = text.slice(left.length, text.length - right.length);
      if (validName(raw)) {
        name = raw;
        break;
      }
    }
  }
  if (validName(name)) return { name, text, translated };
}
function createObservers(manager, members, ops) {
  let sampled = false,
    sources = new Map(),
    seenNow = new Set(),
    lastSample = 0,
    reliable = false;
  const missing = new Map(),
    states = new Map(),
    recent = new Map(),
    attached = new WeakSet();
  const notify = (...args) =>
    members.notifyPlayer(...args).catch(() => console.error('[notify] penyimpanan gagal'));
  function record(name, state, ts) {
    ops?.run('INSERT INTO events(kind,player,ts,detail) VALUES(?,?,?,?)', state, name, ts, '');
  }
  function attach(instance, bot) {
    if (attached.has(bot)) return;
    attached.add(bot);
    function remember(p) {
      if (liveBot(instance) === bot && validName(p?.username))
        recent.set(p.username.toLowerCase(), Date.now());
    }
    bot.on('playerJoined', remember);
    bot.on('playerLeft', remember);
    bot.on('message', (c, pos, sender) => {
      if (instance.server?.observe === false || liveBot(instance) !== bot) return;
      const event = parseDeath(c, pos, bot.registry?.language, sender, instance.server?.deathTemplates);
      if (!event) return;
      const { name, text, translated } = event,
        now = Date.now(),
        key = name.toLowerCase();
      const known =
        now - (recent.get(key) || 0) < 30000 ||
        Object.keys(bot.players || {}).some((n) => n.toLowerCase() === key);
      if (!translated && !known) return;
      if (ops?.get("SELECT 1 FROM events WHERE kind='death' AND player=? AND ts>?", name, now - 3000)) return;
      record(name, 'death', now);
      notify('death', name, text);
    });
  }
  function sample(now = Date.now()) {
    const present = new Map(),
      next = new Map(),
      positiveOnly = new Set();
    for (const i of manager.list) {
      const b = liveBot(i, now);
      if (!b || i.server?.observe === false) continue;
      attach(i, b);
      const s = i.session;
      if (i.server?.globalTab !== true && (s.stayInLobby || ['spawn', 'lobby'].includes(s.worldName)))
        positiveOnly.add(b);
      if (s.worldChangedAt && now - s.worldChangedAt < 3000) continue;
      const names = Object.keys(b.players || {}).filter(validName);
      if (!names.length) continue;
      next.set(b, s.worldEpoch);
      for (const n of names) present.set(n.toLowerCase(), n);
    }
    const lost = [...sources].some(([b, epoch]) => !next.has(b) || next.get(b) !== epoch);
    const baseline = !sampled || lost || !next.size || now - lastSample > 20000;
    if (baseline) {
      states.clear();
      missing.clear();
    }
    const expected = manager.list.filter(
      (i) => i.cfg?.ely && i.wantRun && !['spawn', 'lobby'].includes(i.session?.worldName),
    );
    reliable =
      [...next.keys()].some((b) => !positiveOnly.has(b)) &&
      (!expected.length ||
        expected.every((i) => next.has(i.session?.bot) && !positiveOnly.has(i.session.bot)) ||
        manager.list.some((i) => i.server?.globalTab === true && next.has(i.session?.bot)));
    for (const [key, name] of present) {
      recent.set(key, now);
      missing.delete(key);
      const prev = states.get(key);
      if (prev?.state === 'online') continue;
      states.set(key, { name, state: 'online', since: now });
      if (!baseline) {
        record(name, 'online', now);
        notify(
          'online',
          name,
          '🟢 ' +
            name +
            ' online · ' +
            wib(now) +
            (prev ? '\nOffline terpantau ' + duration(now - prev.since) : ''),
        );
      }
      ops?.run('INSERT OR REPLACE INTO presence VALUES(?,?,?,?)', name, 'online', now, now);
    }
    for (const [key, p] of states) {
      if (!reliable) {
        missing.delete(key);
        continue;
      }
      if (present.has(key) || p.state !== 'online') continue;
      if (!missing.has(key)) missing.set(key, now);
      if (now - missing.get(key) < 15000) continue;
      const ts = missing.get(key);
      record(p.name, 'offline', ts);
      notify(
        'offline',
        p.name,
        '🔴 ' + p.name + ' offline · ' + wib(ts) + '\nOnline terpantau ' + duration(ts - p.since),
      );
      p.state = 'offline';
      p.since = ts;
      ops?.run('INSERT OR REPLACE INTO presence VALUES(?,?,?,?)', p.name, 'offline', ts, ts);
      missing.delete(key);
    }
    for (const [key, t] of recent) if (now - t > 30000) recent.delete(key);
    sources = next;
    seenNow = new Set(present.keys());
    sampled = !!next.size;
    lastSample = now;
  }
  function status(player, now = Date.now()) {
    if (!sampled || now - lastSample > 15000) return 'unknown';
    const k = player.toLowerCase();
    return seenNow.has(k) ? 'online' : !reliable || missing.has(k) ? 'unknown' : 'offline';
  }
  return { attach, sample, status, states };
}
module.exports = { createObservers, observerState, bindWorld, liveBot, validName, parseDeath, wib };
