'use strict';
/**
 * BotMC: multi-bot Minecraft (auto-fishing + pemantau + anti-grief + dashboard).
 * Konfigurasi: config.json. Jalankan: pm2 start ecosystem.config.js
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./src/config');
const store = require('./src/store');
const notify = require('./src/notify');
const hub = require('./src/hub');
const hist = require('./src/players');
const { Manager } = require('./src/manager');
const { createMembers } = require('./src/members');
const { startWeb } = require('./src/web');

let cfg;
try {
  cfg = config.load();
} catch (e) {
  console.error('Gagal membaca config.json:', e.message);
  process.exit(1);
}

// Password dashboard: jika masih placeholder/kosong, buat acak & simpan di data/
const PLACEHOLDERS = ['', 'GANTI_PASSWORD_INI'];
if (PLACEHOLDERS.includes(cfg.dashboard.password)) {
  const f = path.join(__dirname, 'data', 'dashboard-password.txt');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  let pw = '';
  try { pw = fs.readFileSync(f, 'utf8').trim(); } catch (_) {}
  if (!pw) {
    pw = crypto.randomBytes(9).toString('base64url');
    fs.writeFileSync(f, pw + '\n', { mode: 0o600 });
  }
  cfg.dashboard.password = pw;
  console.log(`[web] Password dashboard sementara: ${pw}  (disimpan di data/dashboard-password.txt; atur sendiri di config.json)`);
}
if (!['127.0.0.1', 'localhost', '::1'].includes(cfg.dashboard.host))
  console.log('[web] PERINGATAN: dashboard tidak hanya di localhost dan tanpa HTTPS. Disarankan SSH tunnel.');

notify.init(cfg.notify, cfg.members);
store.startCleanup(cfg.limits.logRetentionDays);

// event log -> dashboard + notifikasi
store.onEvent((ev) => {
  hub.emit('event', ev);
  if (ev.alert) {
    const d = notify.describe(ev);
    if (d) notify.push(d.text, d.key, ev);
  }
});

const database=process.env.BOTMC_OPERATIONS_DB || path.join(__dirname,'data',process.env.BOTMC_LOCAL_WAHA==='1'?'operations-local.sqlite':'operations.sqlite');
const ops=require('./src/operations').openOperations(database,cfg,config.FILE);
const saveConfig=()=>ops.transaction(()=>{ops.persistMembers();config.save(cfg);});
const manager = new Manager({
  cfg,
  server: cfg.server,
  limits: cfg.limits,
  hub,
  store,
  notifyCfg: cfg.notify,
  hist,
  gcfg: cfg.grief,
  alertCfg: cfg.alerts,
  saveConfig,
  passwordFor: (bot) => members.passwordFor(bot),
});

let members;
try {
  members = createMembers({ cfg, manager, notify, saveConfig, ops });
} catch (e) {
  console.error('[members]', e.message);
  process.exit(1);
}
manager.observers=manager.env.observers=require('./src/observers').createObservers(manager,members,ops);
manager.ely=manager.env.ely=require('./src/ely').createEly({manager,members,ops,cfg,saveConfig});
setInterval(()=>manager.observers.sample(),1000).unref();
setInterval(()=>manager.ely.tick(),200).unref();
setInterval(()=>ops.clean(),86400000).unref();
if(cfg.members.enabled)setInterval(()=>ops.flush(notify.sendWhatsApp),750).unref();
startWeb({ cfg, manager, hub, store, notify, hist, members });
manager.startAll();
console.log(`[main] ${manager.list.length} bot dikonfigurasi, server ${cfg.server.host}:${cfg.server.port}`);

// Ringkasan harian (satu pesan per hari)
if (cfg.summary.enabled) {
  const z2 = (n) => String(n).padStart(2, '0');
  let lastDay = '';
  setInterval(() => {
    const d = new Date();
    const day = `${d.getFullYear()}-${z2(d.getMonth() + 1)}-${z2(d.getDate())}`;
    if (day === lastDay || `${z2(d.getHours())}:${z2(d.getMinutes())}` !== cfg.summary.time) return;
    lastDay = day;
    const text = hist.summaryText(day);
    store.logEvent({ type: 'summary', day, text, bot: '-', alert: true });
  }, 30000).unref();
}

// Jangan matikan semua bot karena satu error; keluar hanya jika error beruntun
const errTimes = [];
process.on('uncaughtException', (e) => {
  console.log('[main] uncaughtException:', e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e);
  const t = Date.now();
  errTimes.push(t);
  while (errTimes.length && t - errTimes[0] > 60000) errTimes.shift();
  if (errTimes.length > 10) process.exit(1);
});
process.on('unhandledRejection', (e) => console.log('[main] unhandledRejection:', e && e.message));

function shutdown() {
  console.log('[main] shutdown...');
  try { manager.ely.saveAll(); manager.stopAll(); hist.save(true); store.flush(true); } catch (_) {}
  setTimeout(() => process.exit(0), 500);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
