'use strict';
// Riwayat pemain: SATU catatan per pemain (bukan satu baris log per kejadian).
// Menyimpan: pertama/terakhir terlihat, jumlah kunjungan, total waktu, sesi, item terlihat, aktivitas.
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', 'data');
const FILE = path.join(DIR, 'players.json');
const MERGE_MS = 120000; // keluar-masuk dalam 2 menit dianggap satu kunjungan
const MAX_SESSIONS = 60, MAX_ITEMS = 40, MAX_PLAYERS = 3000;

let db = {};
let dirty = false;
const viewers = new Map(); // key -> Set(bot yang sedang melihat pemain ini)
const openSess = new Map(); // key -> sesi terbuka
const key = (n) => String(n).toLowerCase();

fs.mkdirSync(DIR, { recursive: true });
try {
  db = JSON.parse(fs.readFileSync(FILE, 'utf8')) || {};
  for (const p of Object.values(db)) for (const s of p.sessions || []) s.open = false; // sesi yang menggantung ditutup
} catch (_) { db = {}; }

function save(sync) {
  if (!dirty) return;
  dirty = false;
  const tmp = FILE + '.tmp';
  const data = JSON.stringify(db);
  try {
    if (sync) { fs.writeFileSync(tmp, data); fs.renameSync(tmp, FILE); }
    else fs.writeFile(tmp, data, (e) => { if (!e) fs.rename(tmp, FILE, () => {}); });
  } catch (_) {}
}
setInterval(() => save(false), 10000).unref();
process.on('exit', () => save(true));

const STAT_KEYS = ['swings', 'breaks', 'tnt', 'lava', 'water', 'fire', 'chest', 'explosion', 'sneakSec', 'sprintSec', 'elytraSec', 'invisSec'];
function rec(name) {
  const k = key(name);
  let p = db[k];
  if (!p) {
    if (Object.keys(db).length >= MAX_PLAYERS) { // buang yang paling lama tidak terlihat (kecuali pantauan)
      const old = Object.entries(db).filter(([, v]) => !v.watch).sort((a, b) => a[1].last - b[1].last)[0];
      if (old) delete db[old[0]];
    }
    p = db[k] = {
      name, first: 0, last: 0, visits: 0, totalSec: 0, lastTick: 0, watch: false, note: '',
      sessions: [], items: {}, stats: Object.fromEntries(STAT_KEYS.map((s) => [s, 0])), flags: {}, bots: [], lastPos: null, lastAct: '',
    };
  }
  return p;
}
function bump(p, k, n) {
  p.stats[k] = (p.stats[k] || 0) + n;
  const s = openSess.get(key(p.name));
  if (s) s.act[k] = (s.act[k] || 0) + n;
}

function describeAct(a) {
  const o = [];
  if (a.breaks) o.push(`menghancurkan ${a.breaks} blok`);
  if (a.explosion) o.push(`ledakan merusak ${a.explosion} blok`);
  if (a.tnt) o.push(`TNT ×${a.tnt}`);
  if (a.lava) o.push(`lava ×${a.lava}`);
  if (a.water) o.push(`air ×${a.water}`);
  if (a.fire) o.push(`api ×${a.fire}`);
  if (a.chest) o.push(`membuka chest ×${a.chest}`);
  if (a.swings >= 20) o.push(`mengayun tangan ${a.swings}×`);
  if (a.sprintSec >= 30) o.push('berlari');
  if (a.elytraSec >= 5) o.push('terbang (elytra)');
  if (a.sneakSec >= 30) o.push('sneak lama');
  if (a.invisSec >= 5) o.push('invisible');
  return o.join(', ') || 'hanya berada/berjalan di area';
}

/* ---------- siklus kunjungan ---------- */
function enter(name, bot, ts, info) {
  const k = key(name);
  const firstEver = !db[k] || !db[k].first;
  const p = rec(name);
  let v = viewers.get(k);
  if (!v) { v = new Set(); viewers.set(k, v); }
  const wasOpen = v.size > 0;
  v.add(bot);
  const awayMs = p.last ? ts - p.last : 0;
  if (!wasOpen) {
    const prev = p.sessions[p.sessions.length - 1];
    if (prev && ts - prev.end < MERGE_MS) { prev.open = true; openSess.set(k, prev); }
    else {
      const s = { start: ts, end: ts, secs: 0, bot, open: true, act: {} };
      p.sessions.push(s);
      if (p.sessions.length > MAX_SESSIONS) p.sessions.shift();
      openSess.set(k, s);
      p.visits++;
    }
    p.lastTick = ts;
    if (!p.first) p.first = ts;
  }
  p.last = ts;
  if (!p.bots.includes(bot)) p.bots.push(bot);
  if (info && info.invisible) p.flags.invisible = true;
  dirty = true;
  return { firstEver, awayMs: wasOpen ? 0 : awayMs, watch: p.watch, visits: p.visits, totalSec: Math.round(p.totalSec) };
}

function seen(name, bot, ts, info) {
  const k = key(name), p = db[k];
  if (!p) return;
  const dt = Math.min(Math.max((ts - (p.lastTick || ts)) / 1000, 0), 30);
  p.lastTick = ts;
  p.totalSec += dt;
  p.last = ts;
  const s = openSess.get(k);
  if (s) { s.end = ts; s.secs = Math.round((ts - s.start) / 1000); }
  if (info) {
    if (info.pos) p.lastPos = info.pos;
    if (info.sneaking) bump(p, 'sneakSec', dt);
    if (info.sprinting) bump(p, 'sprintSec', dt);
    if (info.elytra) bump(p, 'elytraSec', dt);
    if (info.invisible) bump(p, 'invisSec', dt);
  }
  dirty = true;
}

function leave(name, bot, ts) {
  const k = key(name), p = db[k];
  const v = viewers.get(k);
  if (!p || !v) return { secs: 0, summary: '' };
  v.delete(bot);
  if (v.size > 0) return { secs: 0, summary: '', stillSeen: true };
  viewers.delete(k);
  const s = openSess.get(k);
  openSess.delete(k);
  let summary = '';
  if (s) {
    s.open = false; s.end = ts; s.secs = Math.round((ts - s.start) / 1000);
    summary = describeAct(s.act);
    p.lastAct = summary;
  }
  p.last = ts;
  dirty = true;
  return { secs: s ? s.secs : 0, summary };
}

/* ---------- item & aktivitas ---------- */
function addItem(name, info, ts) {
  const p = db[key(name)];
  if (!p) return { isNew: false, alertOk: false };
  let it = p.items[info.key];
  const isNew = !it;
  if (isNew) {
    if (Object.keys(p.items).length >= MAX_ITEMS) {
      const old = Object.entries(p.items).sort((a, b) => a[1].last - b[1].last)[0];
      if (old) delete p.items[old[0]];
    }
    it = p.items[info.key] = {
      name: info.name, label: info.label, base: info.base, lore: info.lore, cmd: info.cmd, ench: info.ench,
      custom: info.custom, weapon: info.weapon, first: ts, last: ts, n: 0, alertAt: 0,
    };
  }
  it.last = ts; it.n++;
  if (info.custom && info.weapon) p.flags.customWeapon = true;
  let alertOk = false;
  if (info.custom && info.weapon && (isNew || ts - it.alertAt > 600000)) { alertOk = true; it.alertAt = ts; }
  dirty = true;
  return { isNew, alertOk };
}

const KIND_STAT = {
  swings: 'swings', break: 'breaks', tnt_place: 'tnt', tnt_ignite: 'tnt', fluid_lava: 'lava', fluid_water: 'water',
  fire: 'fire', chest_open: 'chest', explosion_damage: 'explosion',
};
function activity(name, kind, n) {
  const p = db[key(name)], st = KIND_STAT[kind];
  if (!p || !st) return;
  bump(p, st, n || 1);
  if (st !== 'swings' && st !== 'chest' && (p.stats.breaks >= 10 || ['tnt', 'lava', 'water', 'fire'].includes(st))) p.flags.suspect = true;
  dirty = true;
}

/* ---------- query ---------- */
function brief(name) {
  const p = db[key(name)];
  if (!p) return null;
  return {
    visits: p.visits, totalSec: Math.round(p.totalSec), first: p.first, watch: p.watch, note: p.note,
    suspect: !!p.flags.suspect, lastAct: p.lastAct,
    customItems: Object.values(p.items).filter((i) => i.custom).sort((a, b) => b.last - a.last).slice(0, 4).map((i) => i.label),
    items: Object.values(p.items).sort((a, b) => b.last - a.last).slice(0, 8).map((i) => i.label),
  };
}
function list() {
  return Object.entries(db).map(([k, p]) => ({
    name: p.name, first: p.first, last: p.last, visits: p.visits, totalSec: Math.round(p.totalSec), watch: p.watch, note: p.note,
    flags: p.flags, lastAct: p.lastAct, online: viewers.has(k), lastPos: p.lastPos,
    customItems: Object.values(p.items).filter((i) => i.custom).length, breaks: p.stats.breaks,
  })).sort((a, b) => (b.online - a.online) || b.last - a.last);
}
function detail(name) {
  const p = db[key(name)];
  if (!p) return null;
  return Object.assign({}, p, {
    totalSec: Math.round(p.totalSec), sessions: p.sessions.slice().reverse(),
    items: Object.values(p.items).sort((a, b) => (b.custom - a.custom) || b.last - a.last), online: viewers.has(key(name)),
  });
}
function setWatch(name, on, note) {
  const p = rec(name);
  p.watch = !!on;
  if (note !== undefined) p.note = String(note).slice(0, 200);
  dirty = true;
  return true;
}

const csvCell = (v) => {
  let s = String(v == null ? '' : v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // cegah injeksi formula Excel
  return '"' + s.replace(/"/g, '""') + '"';
};
function exportCsv() {
  const iso = (t) => (t ? new Date(t).toISOString() : '');
  const rows = [['nama', 'pertama_terlihat', 'terakhir_terlihat', 'kunjungan', 'total_menit', 'blok_hancur', 'tnt', 'lava', 'air', 'api', 'ayunan', 'pantauan', 'item_custom', 'catatan']];
  for (const p of Object.values(db)) {
    rows.push([p.name, iso(p.first), iso(p.last), p.visits, Math.round(p.totalSec / 60), p.stats.breaks, p.stats.tnt, p.stats.lava, p.stats.water,
      p.stats.fire, p.stats.swings, p.watch ? 'ya' : '', Object.values(p.items).filter((i) => i.custom).length, p.note]);
  }
  return rows.map((r) => r.map(csvCell).join(',')).join('\n');
}

const dayRange = (d) => { const a = new Date(d + 'T00:00:00'); return [a.getTime(), a.getTime() + 86400000]; };
function summaryText(day) {
  const [a, b] = dayRange(day);
  const rows = [];
  for (const p of Object.values(db)) {
    const ss = p.sessions.filter((s) => s.start >= a && s.start < b);
    if (!ss.length) continue;
    rows.push({ name: p.name, secs: ss.reduce((t, s) => t + (s.secs || 0), 0), visits: ss.length, isNew: p.first >= a && p.first < b, breaks: ss.reduce((t, s) => t + ((s.act && s.act.breaks) || 0), 0), cw: !!p.flags.customWeapon, watch: p.watch });
  }
  if (!rows.length) return `📊 Ringkasan ${day}: tidak ada pemain lain yang terdeteksi.`;
  rows.sort((x, y) => y.secs - x.secs);
  const fmt = (s) => (s >= 3600 ? `${Math.floor(s / 3600)}j ${Math.floor((s % 3600) / 60)}m` : `${Math.max(1, Math.round(s / 60))}m`);
  const lines = [`📊 Ringkasan ${day}`, `${rows.length} pemain terdeteksi, ${rows.filter((r) => r.isNew).length} baru.`];
  rows.slice(0, 8).forEach((r) => lines.push(`• ${r.name}: ${fmt(r.secs)} (${r.visits}×)${r.isNew ? ' 🆕' : ''}${r.breaks ? ` ⛏${r.breaks}` : ''}${r.cw ? ' ⚔' : ''}${r.watch ? ' 👁' : ''}`));
  if (rows.length > 8) lines.push(`…dan ${rows.length - 8} lainnya.`);
  return lines.join('\n');
}

module.exports = { enter, seen, leave, addItem, activity, brief, list, detail, setWatch, exportCsv, summaryText, describeAct, save, MERGE_MS };
