'use strict';
/**
 * attachTab   : daftar pemain online (seperti tab list Minecraft).
 * attachWatch : pemain di render distance (termasuk invisible) + deteksi grief.
 *
 * Catatan akurasi: server TIDAK memberi tahu siapa pelaku perusakan blok.
 * Pelaku ditebak dari (1) packet block_break_animation, (2) pemain terdekat yang
 * baru mengayun tangan, (3) sumber ledakan/TNT. Pemain whitelist diabaikan total.
 */

const { gearOf, pinnedOf } = require('./items');

const AIR = new Set(['air', 'cave_air', 'void_air']);
const DANGER = new Set(['tnt_place', 'tnt_ignite', 'fluid_lava', 'fluid_water', 'fire']); // alert instan
const IGNORE = new Set([
  'fire', 'soul_fire', 'snow', 'short_grass', 'grass', 'tall_grass', 'fern', 'large_fern',
  'seagrass', 'tall_seagrass', 'kelp', 'kelp_plant', 'vine', 'dead_bush', 'light', 'structure_void',
]);
const SOURCES = new Set([
  'creeper', 'tnt', 'primed_tnt', 'end_crystal', 'ender_crystal', 'tnt_minecart', 'minecart_tnt',
  'wither_skull', 'fireball', 'small_fireball', 'wither', 'ghast', 'dragon_fireball',
]);
const fluidOf = (n) =>
  n === 'lava' || n === 'flowing_lava' ? 'lava' : n === 'water' || n === 'flowing_water' ? 'water' : null;
const r1 = (n) => Math.round(n * 10) / 10;
const dist3 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const bkey = (p) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
const now = () => Date.now();

/* ============================ TAB LIST ============================ */
function attachTab(bot, ctx) {
  let timer = null;
  const readyAt = now() + 6000; // abaikan banjir "join" saat bot baru masuk

  function snapshot() {
    const arr = [];
    for (const p of Object.values(bot.players || {})) {
      let disp = null;
      try {
        if (p.displayName) {
          const s = p.displayName.toString();
          if (s && s !== p.username) disp = s.slice(0, 64);
        }
      } catch (_) {}
      arr.push({
        name: String(p.username).slice(0, 32), uuid: p.uuid, ping: p.ping, gm: p.gamemode, disp,
        wl: ctx.isWl(p.username), me: p.username === bot.username,
      });
    }
    arr.sort((a, b) => (a.gm === 3) - (b.gm === 3) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    let header = '', footer = '';
    try {
      header = (bot.tablist && bot.tablist.header && bot.tablist.header.toString()) || '';
      footer = (bot.tablist && bot.tablist.footer && bot.tablist.footer.toString()) || '';
    } catch (_) {}
    return { bot: ctx.botName, total: arr.length, players: arr, header: header.slice(0, 300), footer: footer.slice(0, 300) };
  }

  function schedule() {
    if (timer || !ctx.hasClients()) return;
    timer = setTimeout(() => { timer = null; ctx.pushTab(snapshot()); }, ctx.params().tabDebounce);
  }
  const onJoin = (p) => {
    if (now() > readyAt && p.username !== bot.username && !ctx.isWl(p.username))
      ctx.emit({ type: 'join', name: p.username });
    schedule();
  };
  const onLeft = (p) => {
    if (now() > readyAt && p.username !== bot.username && !ctx.isWl(p.username))
      ctx.emit({ type: 'quit', name: p.username });
    schedule();
  };
  bot.on('playerJoined', onJoin);
  bot.on('playerLeft', onLeft);
  bot.on('playerUpdated', schedule);
  return {
    snapshot,
    stop() {
      clearTimeout(timer);
      try {
        bot.removeListener('playerJoined', onJoin);
        bot.removeListener('playerLeft', onLeft);
        bot.removeListener('playerUpdated', schedule);
      } catch (_) {}
    },
  };
}

/* ============================ WATCH ============================ */
function attachWatch(bot, ctx) {
  const P = () => ctx.params();
  const seen = new Map(); // entity.id -> rec (pemain non-whitelist di render)
  const swings = new Map(); // entity.id -> ts ayun tangan terakhir
  const breaking = new Map(); // "x,y,z" -> {id, ts} dari block_break_animation
  const explosions = [];
  const goneSources = [];
  const tnts = new Map();
  const fluidSources = [];
  const cases = new Map(); // kasus grief per pelaku
  const swingCnt = new Map(); // jumlah ayunan tangan sejak scan terakhir
  const H = ctx.hist;
  const chestSeen = new Map();
  const timers = new Set();
  let candCache = { ts: 0, list: [] };
  let scanTimer = null;
  let houseTimer = null;
  let stopped = false;
  let muteUntil = 0;

  const later = (ms, fn) => {
    const t = setTimeout(() => { timers.delete(t); if (!stopped) fn(); }, ms);
    timers.add(t);
    return t;
  };

  const isPlayer = (e) => !!e && e.type === 'player' && !!e.username && e !== bot.entity && !!e.position;

  function flagsOf(e) {
    const m = e.metadata;
    const f = m && typeof m[0] === 'number' ? m[0] : 0;
    const pose = Number(m && m[6]) || 0;
    return {
      onFire: !!(f & 1), sneaking: !!(f & 2) || pose === 5, sprinting: !!(f & 8),
      invisible: !!(f & 0x20), glowing: !!(f & 0x40), elytra: !!(f & 0x80),
    };
  }

  function describe(e) {
    const gear = gearOf(e);
    const pin = pinnedOf(gear);
    const main = gear.find((g) => g.slot === 'Tangan utama');
    const pl = bot.players && bot.players[e.username];
    const slim = (g) => ({ slot: g.slot, name: g.name, base: g.base, label: g.label, custom: g.custom, weapon: g.weapon, lore: g.lore, cmd: g.cmd, ench: g.ench });
    return Object.assign(
      {
        id: e.id, name: e.username, uuid: e.uuid,
        x: r1(e.position.x), y: r1(e.position.y), z: r1(e.position.z),
        dist: bot.entity ? r1(dist3(e.position, bot.entity.position)) : 0,
        yaw: r1(e.yaw || 0),
        held: main ? main.label : null,
        gear: gear.map(slim), pinned: pin ? slim(pin) : null,
        gm: pl ? pl.gamemode : null, ping: pl ? pl.ping : null,
        h: H.brief(e.username),
      },
      flagsOf(e)
    );
  }

  /* ---------- pelacakan pemain di render ---------- */
  function track(e) {
    if (!isPlayer(e) || ctx.isWl(e.username) || seen.has(e.id)) return;
    const rec = { id: e.id, name: e.username, since: now(), invisible: false, announced: false, last: null, sigs: new Set(), refs: null };
    seen.set(e.id, rec);
    later(450, () => {
      const cur = bot.entities[e.id];
      if (!cur || seen.get(e.id) !== rec || rec.announced) return;
      rec.announced = true;
      const d = describe(cur);
      rec.invisible = d.invisible;
      const r = H.enter(d.name, ctx.botName, now(), d);
      if (now() < muteUntil) { inspect(rec, cur); return; }
      const reMs = (ctx.alertCfg().reAlertMin || 360) * 60000;
      let alertKind = null;
      if (r.firstEver) alertKind = 'unknown';
      else if (r.watch) alertKind = 'watch';
      else if (r.awayMs > reMs) alertKind = 'return';
      else if (d.invisible) alertKind = 'invisible';
      ctx.emit({
        type: 'enter', name: d.name, x: d.x, y: d.y, z: d.z, dist: d.dist, invisible: d.invisible, held: d.held, gm: d.gm,
        visits: r.visits, totalSec: r.totalSec, firstEver: r.firstEver, alertKind,
        pinned: d.pinned ? { label: d.pinned.label, lore: d.pinned.lore } : null,
        alert: !!alertKind && ctx.notifyEnter(),
        volatile: !alertKind, // enter biasa tidak masuk file log (riwayat sudah di data pemain)
      });
      inspect(rec, cur);
    });
  }

  // Baca perlengkapan; deteksi senjata custom (lore / CustomModelData)
  function inspect(rec, e) {
    const eq = e.equipment || [];
    let same = !!rec.refs && rec.refs.length === eq.length;
    if (same) for (let i = 0; i < eq.length; i++) if (rec.refs[i] !== eq[i]) { same = false; break; }
    if (same) return;
    rec.refs = eq.slice();
    for (const g of gearOf(e)) {
      if (rec.sigs.has(g.key)) continue;
      rec.sigs.add(g.key);
      const r = H.addItem(rec.name, g, now());
      if (r.alertOk && now() >= muteUntil) {
        ctx.emit({
          type: 'custom_weapon', name: rec.name, slot: g.slot,
          item: { label: g.label, base: g.base, lore: g.lore, cmd: g.cmd, ench: g.ench },
          x: r1(e.position.x), y: r1(e.position.y), z: r1(e.position.z), alert: true,
        });
      }
    }
  }

  function untrack(id, ent) {
    const rec = seen.get(id);
    if (!rec) return;
    seen.delete(id);
    swingCnt.delete(id);
    if (!rec.announced) return;
    const r = H.leave(rec.name, ctx.botName, now());
    if (now() < muteUntil) return;
    const p = ent && ent.position ? ent.position : rec.last || { x: 0, y: 0, z: 0 };
    const x = r1(p.x), y = r1(p.y), z = r1(p.z);
    later(700, () => {
      const online = !!(bot.players && bot.players[rec.name]);
      ctx.emit({
        type: 'leave', name: rec.name, reason: online ? 'keluar-render' : 'logout', x, y, z,
        secs: r.secs, summary: r.summary, invisible: rec.invisible, volatile: true,
      });
    });
  }

  function scan() {
    if (stopped || !bot.entity) return;
    const present = new Set();
    for (const e of Object.values(bot.entities)) {
      if (!isPlayer(e)) continue;
      if (ctx.isWl(e.username)) { seen.delete(e.id); continue; }
      present.add(e.id);
      if (!seen.has(e.id)) track(e);
      const rec = seen.get(e.id);
      if (!rec) continue;
      rec.last = { x: e.position.x, y: e.position.y, z: e.position.z };
      if (!rec.announced) continue;
      const f = flagsOf(e);
      H.seen(rec.name, ctx.botName, now(), {
        pos: { x: Math.round(e.position.x), y: Math.round(e.position.y), z: Math.round(e.position.z) },
        sneaking: f.sneaking, sprinting: f.sprinting, elytra: f.elytra, invisible: f.invisible,
      });
      const sc = swingCnt.get(e.id);
      if (sc) { H.activity(rec.name, 'swings', sc); swingCnt.delete(e.id); }
      inspect(rec, e);
      if (f.invisible !== rec.invisible) {
        rec.invisible = f.invisible;
        ctx.emit({
          type: f.invisible ? 'invisible' : 'visible', name: e.username,
          x: r1(e.position.x), y: r1(e.position.y), z: r1(e.position.z),
          alert: f.invisible && ctx.notifyEnter(), volatile: !f.invisible,
        });
      }
    }
    for (const id of [...seen.keys()]) if (!present.has(id)) untrack(id, null);
    if (ctx.hasClients()) ctx.pushPlayers(snapshot());
  }

  function snapshot() {
    const list = [];
    let wlHidden = 0;
    for (const e of Object.values(bot.entities)) {
      if (!isPlayer(e)) continue;
      if (ctx.isWl(e.username)) { wlHidden++; continue; }
      const d = describe(e);
      const rec = seen.get(e.id);
      d.since = rec ? rec.since : now();
      list.push(d);
    }
    list.sort((a, b) => a.dist - b.dist);
    const pos = bot.entity ? { x: r1(bot.entity.position.x), y: r1(bot.entity.position.y), z: r1(bot.entity.position.z) } : null;
    return { bot: ctx.botName, ts: now(), pos, range: ctx.rangeBlocks(), wlHidden, list };
  }

  /* ---------- atribusi pelaku ---------- */
  function cands() {
    const t = now();
    if (t - candCache.ts < 150) return candCache.list;
    const list = [];
    for (const e of Object.values(bot.entities)) {
      if (!isPlayer(e)) continue;
      list.push({ id: e.id, name: e.username, pos: e.position, wl: ctx.isWl(e.username) });
    }
    candCache = { ts: t, list };
    return list;
  }
  const eyeDist = (p, c) => dist3({ x: p.pos.x, y: p.pos.y + 1.6, z: p.pos.z }, c);

  function nearestPlayer(pos, maxD) {
    let best = null, bd = 1e9;
    for (const p of cands()) {
      const d = dist3(p.pos, pos);
      if (d <= maxD && d < bd) { best = p; bd = d; }
    }
    return best;
  }

  function attributeSwing(pos, win, maxD) {
    const t = now();
    const c = { x: pos.x + 0.5, y: pos.y + 0.5, z: pos.z + 0.5 };
    let best = null, bd = 1e9;
    for (const p of cands()) {
      if (t - (swings.get(p.id) || 0) > win) continue; // waktu ayun dibaca langsung (bukan dari cache)
      const d = eyeDist(p, c);
      if (d <= maxD && d < bd) { best = p; bd = d; }
    }
    return best ? { name: best.name, wl: best.wl, how: 'swing' } : null;
  }

  function attributeBreak(pos, t) {
    const br = breaking.get(`${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`);
    if (br && t - br.ts < 8000) {
      const e = bot.entities[br.id];
      if (e && e.username) return { name: e.username, wl: ctx.isWl(e.username), how: 'break-anim' };
      return { name: 'unknown', wl: false, how: 'break-anim' };
    }
    return attributeSwing(pos, 1500, 8);
  }

  /* ---------- kasus grief per pelaku: alert instan, lalu ringkasan tiap N detik ---------- */
  const tNew = () => ({ n: 0, counts: {}, blocks: new Map(), min: null, max: null });
  function tAdd(t, kind, pos, name) {
    const x = Math.floor(pos.x), y = Math.floor(pos.y), z = Math.floor(pos.z);
    t.n++;
    t.counts[kind] = (t.counts[kind] || 0) + 1;
    t.blocks.set(name, (t.blocks.get(name) || 0) + 1);
    t.min = t.min ? [Math.min(t.min[0], x), Math.min(t.min[1], y), Math.min(t.min[2], z)] : [x, y, z];
    t.max = t.max ? [Math.max(t.max[0], x), Math.max(t.max[1], y), Math.max(t.max[2], z)] : [x, y, z];
  }
  const tOut = (t) => ({
    n: t.n, counts: t.counts, min: t.min, max: t.max,
    blocks: [...t.blocks.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8),
  });

  function addAction(kind, actor, pos, blockName, meta) {
    meta = meta || {};
    const t = now(), g = ctx.gcfg();
    const ck = actor ? 'p:' + actor : 'x:' + (meta.source || 'unknown');
    let c = cases.get(ck);
    const px = Math.floor(pos.x), py = Math.floor(pos.y), pz = Math.floor(pos.z);
    if (!c) {
      c = { key: ck, actor, source: meta.source, how: meta.how, start: t, last: t, lastReport: t, announced: false, total: tNew(), win: tNew(), dangerAt: {} };
      cases.set(ck, c);
    }
    c.last = t;
    tAdd(c.total, kind, pos, blockName);
    tAdd(c.win, kind, pos, blockName);
    if (actor) H.activity(actor, kind, 1);
    const alertable = !!actor;
    if (DANGER.has(kind)) {
      if (!c.dangerAt[kind] || t - c.dangerAt[kind] > 15000) {
        c.dangerAt[kind] = t;
        c.announced = true;
        ctx.emit({ type: 'grief', phase: 'danger', kind, actor, how: meta.how, source: meta.source, x: px, y: py, z: pz, alert: alertable });
      }
    } else if (!c.announced && alertable && c.total.n >= g.minStart) {
      c.announced = true;
      ctx.emit({ type: 'grief', phase: 'start', kind, actor, how: c.how, x: px, y: py, z: pz, total: tOut(c.total), alert: true });
    }
    if (cases.size > 100) reportCases(true);
  }

  function emitUpdate(c, t) {
    ctx.emit({
      type: 'grief', phase: 'update', actor: c.actor, secs: Math.max(1, Math.round((t - c.lastReport) / 1000)),
      window: tOut(c.win), total: { n: c.total.n, counts: c.total.counts }, alert: !!c.actor,
    });
    c.win = tNew();
    c.lastReport = t;
  }

  function reportCases(force) {
    const t = now(), g = ctx.gcfg();
    for (const [k, c] of cases) {
      const closing = force || t - c.last >= g.closeSec * 1000;
      if (c.announced && c.win.n > 0 && (closing || t - c.lastReport >= g.intervalSec * 1000)) emitUpdate(c, t);
      else if (t - c.lastReport >= g.intervalSec * 1000) { if (!c.announced) c.win = tNew(); c.lastReport = t; }
      if (closing) {
        cases.delete(k);
        ctx.emit({
          type: 'grief', phase: 'end', actor: c.actor, source: c.source,
          durationSec: Math.round((c.last - c.start) / 1000) + 1, total: tOut(c.total), alert: false,
        });
      }
    }
  }

  /* ---------- ledakan ---------- */
  function onExplosion(p) {
    try {
      const c = p.center || p;
      const x = Number(c.x), y = Number(c.y), z = Number(c.z);
      if (![x, y, z].every(Number.isFinite)) return;
      const t = now();
      const radius = Number(p.radius != null ? p.radius : p.power) || 4;
      const center = { x, y, z };

      // sumber: entity (tnt/creeper/...) yang baru saja hilang di dekat pusat
      let src = null, sd = 1e9;
      for (const g of goneSources) {
        const d = dist3(g.pos, center);
        if (t - g.ts < 5000 && d <= 8 && d < sd) { src = g; sd = d; }
      }
      let actor = null;
      if (src && src.actor) actor = src.actor;
      else if (!src || src.name !== 'creeper') {
        const a = nearestPlayer(center, 14);
        if (a) actor = a.name;
      }
      const wlActor = !!actor && ctx.isWl(actor);
      const ex = {
        ts: t, x, y, z, radius, source: src ? src.name : 'unknown',
        actor: wlActor ? null : actor, ignore: wlActor, counted: new Set(),
      };
      explosions.push(ex);
      if (explosions.length > 12) explosions.shift();
      if (ex.ignore) return;

      // hitung blok dari daftar packet SEBELUM mineflayer menghapusnya (listener ini prepend)
      const offs = p.affectedBlockOffsets || p.records || [];
      const V = bot.entity.position.constructor;
      for (const o of offs) {
        const bp = { x: Math.floor(x) + o.x, y: Math.floor(y) + o.y, z: Math.floor(z) + o.z };
        let b = null;
        try { b = bot.blockAt(new V(bp.x, bp.y, bp.z)); } catch (_) {}
        if (!b || AIR.has(b.name) || fluidOf(b.name) || IGNORE.has(b.name)) continue;
        ex.counted.add(bkey(bp));
        addAction('explosion_damage', ex.actor, bp, b.name, { source: ex.source });
      }
      ctx.emit({
        type: 'explosion', source: ex.source, actor: ex.actor, x: r1(x), y: r1(y), z: r1(z),
        radius: r1(radius), affected: offs.length, alert: ex.source === 'tnt' || ex.source === 'primed_tnt' || !!ex.actor,
      });
    } catch (_) {}
  }

  function findExplosion(pos, t) {
    for (let i = explosions.length - 1; i >= 0; i--) {
      const ex = explosions[i];
      if (t - ex.ts < 3000 && dist3(ex, pos) <= Math.max(6, ex.radius * 1.5 + 1)) return ex;
    }
    return null;
  }

  /* ---------- perubahan blok ---------- */
  function safeLevel(n) {
    try {
      const pr = n.getProperties && n.getProperties();
      if (pr && pr.level !== undefined) return Number(pr.level);
    } catch (_) {}
    return null;
  }

  function onFluidAppear(fl, n, pos, t) {
    const level = safeLevel(n);
    const spread = () => {
      for (const s of fluidSources)
        if (s.fluid === fl && t - s.ts < 120000 && dist3(s.pos, pos) <= 40) { s.spread++; break; }
    };
    if (level !== null && level !== 0) return spread();
    const a = attributeSwing(pos, 1500, 8);
    if (!a || a.wl) { if (level === null) spread(); return; }
    fluidSources.push({ fluid: fl, pos: { x: pos.x, y: pos.y, z: pos.z }, ts: t, actor: a.name, spread: 0, reported: false });
    addAction('fluid_' + fl, a.name, pos, fl, { how: a.how });
  }

  function onBreak(o, pos, t) {
    const ex = findExplosion(pos, t);
    if (ex) {
      if (ex.ignore || ex.counted.has(bkey(pos))) return;
      ex.counted.add(bkey(pos));
      addAction('explosion_damage', ex.actor, pos, o.name, { source: ex.source });
      return;
    }
    const a = attributeBreak(pos, t);
    if (!a || a.wl) return;
    addAction('break', a.name, pos, o.name, { how: a.how });
  }

  function onBlockUpdate(o, n) {
    try {
      if (!o || !n || o.type === n.type) return;
      const on = o.name, nn = n.name, pos = n.position, t = now();
      const fl = fluidOf(nn);
      if (fl) { if (!fluidOf(on)) onFluidAppear(fl, n, pos, t); return; }
      if (nn === 'tnt' || nn === 'fire' || nn === 'soul_fire') {
        if (AIR.has(on) || IGNORE.has(on)) {
          const a = attributeSwing(pos, 1500, 8);
          if (a && !a.wl) addAction(nn === 'tnt' ? 'tnt_place' : 'fire', a.name, pos, nn, { how: a.how });
        }
        return;
      }
      if (on === 'tnt' && AIR.has(nn)) {
        const a = attributeSwing(pos, 1500, 8);
        if (a && !a.wl) addAction('tnt_ignite', a.name, pos, 'tnt', { how: a.how });
        return;
      }
      if (AIR.has(nn) && !AIR.has(on) && !fluidOf(on) && !IGNORE.has(on)) onBreak(o, pos, t);
    } catch (_) {}
  }

  /* ---------- listener entity / packet ---------- */
  const onSpawn = (e) => {
    if (isPlayer(e)) return track(e);
    if (e && (e.name === 'tnt' || e.name === 'primed_tnt')) {
      const a = nearestPlayer(e.position, 10);
      tnts.set(e.id, { actor: a ? a.name : null, ts: now() });
    }
  };
  const onGone = (e) => {
    if (!e) return;
    if (seen.has(e.id)) untrack(e.id, e);
    if (SOURCES.has(e.name) && e.position) {
      const rec = tnts.get(e.id);
      goneSources.push({ name: e.name, pos: { x: e.position.x, y: e.position.y, z: e.position.z }, ts: now(), actor: rec ? rec.actor : null });
      if (goneSources.length > 40) goneSources.shift();
    }
    tnts.delete(e.id);
  };
  const onAnim = (p) => {
    if (p && (p.animation === 0 || p.animation === 3)) {
      swings.set(p.entityId, now());
      swingCnt.set(p.entityId, (swingCnt.get(p.entityId) || 0) + 1);
    }
  };
  const onBreakAnim = (p) => {
    const l = p && p.location;
    if (l) breaking.set(`${l.x},${l.y},${l.z}`, { id: p.entityId, ts: now() });
  };
  const onChest = (block, isOpen) => {
    if (!P().chest || !isOpen || isOpen < 1 || !block) return;
    const k = bkey(block.position);
    if (now() - (chestSeen.get(k) || 0) < 10000) return;
    chestSeen.set(k, now());
    const a = nearestPlayer(block.position, 8);
    if (!a || a.wl) return;
    H.activity(a.name, 'chest_open', 1);
    ctx.emit({ type: 'grief', phase: 'info', kind: 'chest_open', actor: a.name, x: Math.floor(block.position.x), y: Math.floor(block.position.y), z: Math.floor(block.position.z), alert: false });
  };
  const onRespawn = () => {
    muteUntil = now() + 3000;
    for (const rec of seen.values()) if (rec.announced) H.leave(rec.name, ctx.botName, now());
    seen.clear();
  };

  bot.on('entitySpawn', onSpawn);
  bot.on('entityGone', onGone);
  bot.on('blockUpdate', onBlockUpdate);
  bot.on('chestLidMove', onChest);
  bot.on('respawn', onRespawn);
  bot._client.on('animation', onAnim);
  bot._client.on('block_break_animation', onBreakAnim);
  bot._client.prependListener('explosion', onExplosion);

  function house() {
    const t = now();
    reportCases(false);
    for (const id of swingCnt.keys()) if (!seen.has(id)) swingCnt.delete(id);
    for (const [k, v] of swings) if (t - v > 10000) swings.delete(k);
    for (const [k, v] of breaking) if (t - v.ts > 10000) breaking.delete(k);
    while (explosions.length && t - explosions[0].ts > 15000) explosions.shift();
    while (goneSources.length && t - goneSources[0].ts > 10000) goneSources.shift();
    for (const [k, v] of tnts) if (t - v.ts > 30000) tnts.delete(k);
    for (const [k, v] of chestSeen) if (t - v > 60000) chestSeen.delete(k);
    for (let i = fluidSources.length - 1; i >= 0; i--) {
      const s = fluidSources[i];
      const age = t - s.ts;
      if (!s.reported && age > 60000) {
        s.reported = true;
        if (s.spread >= 10)
          ctx.emit({
            type: 'grief', phase: 'info', kind: 'fluid_spread', actor: s.actor, fluid: s.fluid, count: s.spread,
            x: Math.floor(s.pos.x), y: Math.floor(s.pos.y), z: Math.floor(s.pos.z), alert: false,
          });
      }
      if (age > 120000) fluidSources.splice(i, 1);
    }
  }

  function startTimers() {
    clearInterval(scanTimer);
    clearInterval(houseTimer);
    scanTimer = setInterval(scan, P().scanMs);
    houseTimer = setInterval(house, 1000);
  }
  startTimers();
  scan();

  return {
    snapshot,
    reconfigure: startTimers,
    stop() {
      try { reportCases(true); } catch (_) {}
      for (const rec of seen.values()) if (rec.announced) { try { H.leave(rec.name, ctx.botName, now()); } catch (_) {} }
      stopped = true;
      clearInterval(scanTimer);
      clearInterval(houseTimer);
      timers.forEach(clearTimeout);
      timers.clear();
      try {
        bot.removeListener('entitySpawn', onSpawn);
        bot.removeListener('entityGone', onGone);
        bot.removeListener('blockUpdate', onBlockUpdate);
        bot.removeListener('chestLidMove', onChest);
        bot.removeListener('respawn', onRespawn);
        bot._client.removeListener('animation', onAnim);
        bot._client.removeListener('block_break_animation', onBreakAnim);
        bot._client.removeListener('explosion', onExplosion);
      } catch (_) {}
      [seen, swings, breaking, tnts, cases, chestSeen, swingCnt].forEach((m) => m.clear());
      explosions.length = 0;
      goneSources.length = 0;
      fluidSources.length = 0;
    },
  };
}

module.exports = { attachTab, attachWatch };
