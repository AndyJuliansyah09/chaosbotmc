'use strict';
const fs = require('fs');
const { randomUUID } = require('node:crypto');
const path = require('path');

const FILE = process.env.BOT_CONFIG || path.join(__dirname, '..', 'config.json');

// Dua mode per bot. Bisa diganti kapan saja dari dashboard.
const MODES = {
  eco: { label: 'Hemat Ekstrem', vd: 3, scanMs: 2500, tabDebounce: 2500, aggregateMs: 3500, samples: 3, chest: false },
  quality: { label: 'Kualitas', vd: 8, scanMs: 700, tabDebounce: 800, aggregateMs: 2000, samples: 10, chest: true },
};
const modeParams = (m) => MODES[m] || MODES.eco;
const clamp = (n, a, b) => Math.min(b, Math.max(a, n));

function normalize(raw) {
  const cfg = {
    server: Object.assign({ host: 'localhost', port: 25565, version: '' }, raw.server),
    dashboard: Object.assign({ host: '127.0.0.1', port: 3007, password: '', allowIps: [], https: false }, raw.dashboard),
    notify: Object.assign({ discordWebhook: '', telegramToken: '', telegramChatId: '', webhookUrl: '', webhookSecret: '', whatsappUrl: '', whatsappApiKey: '', whatsappSession: 'default', whatsappChatId: '', whatsappTypes: ['enter', 'invisible', 'custom_weapon', 'grief', 'explosion', 'bot', 'summary'], whatsappMaxPerHour: 60, tags: {}, onEnter: true }, raw.notify),
    limits: Object.assign({ maxViewDistance: 10, logRetentionDays: 14 }, raw.limits),
    grief: Object.assign({ minStart: 3, intervalSec: 30, closeSec: 60 }, raw.grief),
    alerts: Object.assign({ reAlertMin: 360 }, raw.alerts),
    summary: Object.assign({ enabled: true, time: '21:00' }, raw.summary),
    members: Object.assign({ enabled: false, publicPort: 0, publicUrl: '', backendUrl: '', maxPerMember: 2, maxBots: 10, maxElyBots: 10, accounts: [] }, raw.members),
    ely: raw.ely || {},
    bots: [],
  };
  if (!['127.0.0.1', '::1', 'localhost'].includes(cfg.dashboard.host)) cfg.dashboard.host = '127.0.0.1';
  const port = cfg.members.publicPort;
  if (!Number.isInteger(port) || port < 0 || port > 65535 || (port && port === Number(cfg.dashboard.port))) {
    throw new Error('members.publicPort harus 0 atau port berbeda dari dashboard.port.');
  }
  if (cfg.members.enabled && cfg.members.backendUrl) {
    const frontend = URL.parse(cfg.members.publicUrl);
    const backend = URL.parse(cfg.members.backendUrl);
    const parent = url => url.hostname.split('.').slice(1).join('.');
    const valid = url => url && url.protocol === 'https:' && url.href === url.origin + '/' && !url.port;
    if (!valid(frontend) || !valid(backend) || frontend.origin === backend.origin ||
        !parent(frontend).includes('.') || parent(frontend) !== parent(backend)) {
      throw new Error('Untuk frontend terpisah, gunakan dua subdomain HTTPS dari domain yang sama.');
    }
  }
  const names = new Set();
  (raw.bots || []).forEach((b, i) => {
    const name = String(b.name || `bot${i + 1}`).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24) || `bot${i + 1}`;
    if (names.has(name)) throw new Error(`Nama bot dobel: ${name}`);
    names.add(name);
    cfg.bots.push(normalizeBot(b, name));
  });
  for (const k of ['maxPerMember', 'maxBots','maxElyBots']) {
    if (!Number.isSafeInteger(cfg.members[k]) || cfg.members[k] < 1) throw new Error('members.' + k + ' harus bilangan positif');
  }
  if (!Array.isArray(cfg.members.accounts)) throw new Error('members.accounts harus array');
  cfg.members.accounts = cfg.members.accounts.map(({ webPassword, ...member }) => member);
  return cfg;
}

function normalizeBot(b, name) {
  const auth = !b.auth || b.auth === 'offline' ? 'offline' : b.auth === 'microsoft' ? 'microsoft' : 'disabled';
  return {
      enabled: b.enabled !== false && auth !== 'disabled',
      name,
      username: String(b.username || name),
      auth,
      authId: auth === 'microsoft'
        ? (/^[a-f0-9-]{36}$/i.test(b.authId) ? b.authId : randomUUID()) : undefined,
      profileName: auth === 'microsoft' && /^[A-Za-z0-9_]{1,16}$/.test(b.profileName ?? '') ? b.profileName : undefined,
      password: b.password || '',
      passwordEnc: b.passwordEnc || '',
      ely: b.ely===true, proxy: b.proxy ?? undefined,
      owner: b.owner || '',
      temporary: b.temporary === true,
      mode: Object.hasOwn(MODES, b.mode) ? b.mode : 'eco',
      viewDistance: b.viewDistance == null || b.viewDistance === '' ? null : Number(b.viewDistance),
      fishing: b.fishing !== false,
      watch: b.watch !== false,
      debug: !!b.debug,
      automation: b.automation,
      lobby: Object.assign({ enabled: true, hotbar: 4, slot: 11 }, b.lobby),
      fishingOpts: Object.assign(
        { eatBelow: 14, rodMinLeft: 6, reelDelay: 120, recastDelay: 600, biteTimeoutMs: 40000 },
        b.fishingOpts
      ),
  };
}

function load() {
  return normalize(JSON.parse(fs.readFileSync(FILE, 'utf8')));
}

function save(cfg) {
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, FILE);
}

module.exports = { normalizeBot, load, save, modeParams, MODES, clamp, FILE };
