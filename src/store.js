'use strict';
// Whitelist + log event (JSONL per hari, retensi default 14 hari).
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const DATA = path.join(__dirname, '..', 'data');
const LOGS = path.join(DATA, 'logs');
fs.mkdirSync(LOGS, { recursive: true });

/* ---------------- Whitelist ---------------- */
const WL_FILE = path.join(DATA, 'whitelist.json');
const NAME_RE = /^[A-Za-z0-9_.]{1,32}$/;
let wl = new Map(); // lowercase -> nama asli
let disasterWhitelist = new Map();
let own = new Set(); // username bot sendiri (otomatis di-whitelist)

try {
  const arr = JSON.parse(fs.readFileSync(WL_FILE, 'utf8'));
  if (Array.isArray(arr)) arr.forEach((n) => NAME_RE.test(n) && wl.set(n.toLowerCase(), n));
} catch (_) {}

function persistWl() {
  const tmp = WL_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify([...wl.values()], null, 2));
  fs.renameSync(tmp, WL_FILE);
}
const isWhitelisted = (n) => {
  const name = String(n || '').toLowerCase();
  return own.has(name) || wl.has(name) || disasterWhitelist.has(name);
};
const listWhitelist = () => [...new Map([...disasterWhitelist, ...wl]).values()]
  .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
const setDisasterWhitelist = names => {
  disasterWhitelist = new Map(names.map(name => [name.toLowerCase(), name]));
};
function addWhitelist(name) {
  if (!NAME_RE.test(name || '')) return false;
  wl.set(name.toLowerCase(), name);
  persistWl();
  return true;
}
function removeWhitelist(name) {
  const ok = wl.delete(String(name || '').toLowerCase());
  if (ok) persistWl();
  return ok;
}
const setOwn = (names) => { own = new Set(names.map((n) => String(n).toLowerCase())); };

/* ---------------- Log event ---------------- */
const RING_MAX = 400;
const NO_RING = new Set(['chat', 'sent']); // chat disimpan terpisah per bot
const ring = [];
let queue = [];
const listeners = [];

const z2 = (n) => String(n).padStart(2, '0');
const dayStr = (d = new Date()) => `${d.getFullYear()}-${z2(d.getMonth() + 1)}-${z2(d.getDate())}`;

function logEvent(ev) {
  ev.ts = ev.ts || Date.now();
  if (!NO_RING.has(ev.type)) {
    ring.push(ev);
    if (ring.length > RING_MAX) ring.shift();
  }
  if (!ev.volatile) queue.push({ day: dayStr(new Date(ev.ts)), line: JSON.stringify(ev) }); // volatile = hanya live, tidak masuk file log
  for (const fn of listeners) {
    try { fn(ev); } catch (_) {}
  }
  return ev;
}
const onEvent = (fn) => listeners.push(fn);
const recent = (n = 150) => ring.slice(-n);

function flush(sync) {
  if (!queue.length) return;
  const by = {};
  for (const q of queue) (by[q.day] || (by[q.day] = [])).push(q.line);
  queue = [];
  for (const [d, lines] of Object.entries(by)) {
    const f = path.join(LOGS, d + '.jsonl');
    const data = lines.join('\n') + '\n';
    if (sync) fs.appendFileSync(f, data);
    else fs.appendFile(f, data, () => {});
  }
}
setInterval(flush, 2000).unref();

function cleanup(days) {
  const limit = Date.now() - days * 86400000;
  for (const f of fs.readdirSync(LOGS)) {
    const m = /^(\d{4})-(\d{2})-(\d{2})\.jsonl$/.exec(f);
    if (!m) continue;
    if (new Date(+m[1], +m[2] - 1, +m[3]).getTime() < limit) {
      try { fs.unlinkSync(path.join(LOGS, f)); } catch (_) {}
    }
  }
}
function startCleanup(days) {
  cleanup(days);
  setInterval(() => cleanup(days), 6 * 3600 * 1000).unref();
}

const listDays = () =>
  fs.readdirSync(LOGS).map((f) => f.replace('.jsonl', '')).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().reverse();

async function* readChatDay(date, bot) {
  if (date === dayStr()) flush(true);
  const file = path.join(LOGS, date + '.jsonl');
  const lines = readline.createInterface({ input:fs.createReadStream(file), crlfDelay:Infinity });
  try {
    for await (const line of lines) {
      let event;
      try { event = JSON.parse(line); } catch { continue; }
      if (event.bot === bot && (event.type === 'chat' || event.type === 'sent')) yield event;
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

async function queryLogs({ date, type, bot, q, limit }) {
  date = /^\d{4}-\d{2}-\d{2}$/.test(date || '') ? date : dayStr();
  limit = Math.min(Math.max(parseInt(limit, 10) || 200, 1), 500);
  if (date === dayStr()) flush(true);
  if (process.env.BOTMC_BACKEND_TOKEN) {
    const params = new URLSearchParams({ date, limit: String(limit) });
    if (type) params.set('type', type);
    if (bot) params.set('bot', bot);
    if (q) params.set('q', String(q).toLowerCase().slice(0, 80));
    const response = await fetch('http://127.0.0.1:3017/logs?' + params, {
      headers: { 'x-botmc-token': process.env.BOTMC_BACKEND_TOKEN },
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error('Backend riwayat HTTP ' + response.status);
    return response.json();
  }
  const f = path.join(LOGS, date + '.jsonl');
  const out = [];
  if (!fs.existsSync(f)) return out;
  const types = type ? new Set(String(type).split(',')) : null;
  const ql = q ? String(q).toLowerCase().slice(0, 80) : '';
  const rl = readline.createInterface({ input: fs.createReadStream(f), crlfDelay: Infinity });
  for await (const line of rl) {
    if (ql && !line.toLowerCase().includes(ql)) continue;
    let ev;
    try { ev = JSON.parse(line); } catch (_) { continue; }
    if (types && !types.has(ev.type)) continue;
    if (bot && ev.bot !== bot) continue;
    out.push(ev);
    if (out.length > limit) out.shift();
  }
  return out.reverse();
}

for (const sig of ['exit']) process.on(sig, () => { try { flush(true); } catch (_) {} });

module.exports = {
  isWhitelisted, listWhitelist, addWhitelist, removeWhitelist, setOwn, setDisasterWhitelist,
  logEvent, onEvent, recent, flush, startCleanup, dayStr, listDays, readChatDay, queryLogs, NAME_RE,
};
