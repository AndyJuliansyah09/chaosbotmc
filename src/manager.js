'use strict';
const { Session } = require('./session');
const { normalizeBot, modeParams, MODES, clamp } = require('./config');

class BotInstance {
  constructor(cfg, env) {
    this.cfg = cfg; // objek yang sama dengan config.bots[i] (dimutasi lalu disimpan)
    this.env = env; // { server, limits, hub, store, saveConfig, notifyCfg }
    this.server = env.server;
    this.hub = env.hub;
    this.store = env.store;
    this.state = 'stopped';
    this.session = null;
    this.wantRun = false;
    this.attempts = 0;
    this.nextRetryAt = 0;
    this.reconnectTimer = null;
    this.lastError = '';
    this.caught = 0;
    this.lastChatSend = 0;
    this.chatBuf = [];
    this.baseLog = [];

    this.ctx = {
      botName: cfg.name,
      emit: (ev) => this.emitEvent(ev),
      isWl: (n) => this.store.isWhitelisted(n),
      params: () => modeParams(this.cfg.mode),
      hasClients: () => this.hub.clients > 0,
      pushPlayers: (d) => this.hub.emit('players', d),
      pushTab: (d) => this.hub.emit('tab', d),
      notifyEnter: () => !!(env.notifyCfg && env.notifyCfg.onEnter),
      rangeBlocks: () => this.rangeBlocks(),
      hist: env.hist,
      gcfg: () => env.gcfg,
      alertCfg: () => env.alertCfg,
    };
  }

  get name() { return this.cfg.name; }
  log(...a) { console.log(`[${this.name}]`, ...a); }

  viewDistance() {
    const vd = this.cfg.viewDistance != null ? this.cfg.viewDistance : Math.max(8, modeParams(this.cfg.mode).vd);
    return clamp(Math.round(vd) || 3, 2, this.env.limits.maxViewDistance);
  }
  effectiveViewDistance() {
    const b = this.session && this.session.bot;
    const sv = b && b.game && b.game.serverViewDistance;
    return sv ? Math.min(this.viewDistance(), sv) : this.viewDistance();
  }
  rangeBlocks() { return this.effectiveViewDistance() * 16; }

  setState(s) {
    if (this.state === s) return;
    this.state = s;
    this.hub.emit('status', this.status());
  }

  status() {
    const s = this.session;
    const b = s && s.bot;
    return {
      name: this.name, username: this.cfg.username, state: this.state, wantRun: this.wantRun,
      mode: this.cfg.mode, modeLabel: MODES[this.cfg.mode].label,
      vd: this.viewDistance(), effVd: this.effectiveViewDistance(), maxVd: this.env.limits.maxViewDistance,
      fishing: this.cfg.fishing, fishingOn: !!(s && s.fishingEnabled && !s.manual), watch: this.cfg.watch,
      caught: this.caught, attempts: this.attempts,
      retryIn: this.state === 'reconnecting' ? Math.max(0, Math.round((this.nextRetryAt - Date.now()) / 1000)) : 0,
      uptime: s ? Date.now() - s.startedAt : 0, lastError: this.lastError,
      online: b && b.players ? Object.keys(b.players).length : 0,
      dimension: b?.game?.dimension ?? null,
      activity: !b?.entity ? this.state : Date.now() - s.combatAt < 7000 ? 'Fighting' :
        s.casting ? 'Fishing' : b.targetDigBlock ? 'Menambang' :
        Math.hypot(b.entity.velocity?.x || 0, b.entity.velocity?.z || 0) > 0.025 ? 'Bergerak' :
        s.manual ? 'Kontrol manual' : this.state === 'lobby' ? 'Di lobi' : 'Idle',
      health: b && b.health != null ? Math.round(b.health) : null, food: b && b.food != null ? b.food : null,
      pos: b && b.entity ? { x: Math.round(b.entity.position.x), y: Math.round(b.entity.position.y), z: Math.round(b.entity.position.z) } : null,
    };
  }

  emitEvent(ev) { ev.bot = this.name; this.store.logEvent(ev); }

  chat(text) {
    const e = { ts: Date.now(), text: String(text).slice(0, 400) };
    this.chatBuf.push(e);
    if (this.chatBuf.length > 200) this.chatBuf.shift();
    this.emitEvent({ type: 'chat', text: e.text, ts: e.ts });
  }

  sendChat(text) {
    const b = this.session && this.session.bot;
    if (!b || ['connecting', 'reconnecting', 'stopped'].includes(this.state)) return { ok: false, error: 'bot belum terhubung' };
    text = String(text || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 250);
    if (!text) return { ok: false, error: 'pesan kosong' };
    const t = Date.now();
    if (t - this.lastChatSend < 800) return { ok: false, error: 'terlalu cepat' };
    this.lastChatSend = t;
    try { b.chat(text); } catch (e) { return { ok: false, error: e.message }; }
    // command bisa berisi password -> jangan tampilkan argumennya
    const shown = text.startsWith('/') ? text.split(' ')[0] + (text.includes(' ') ? ' …' : '') : text;
    const e = { ts: t, text: shown, me: true };
    this.chatBuf.push(e);
    if (this.chatBuf.length > 200) this.chatBuf.shift();
    this.emitEvent({ type: 'sent', text: shown, ts: t });
    return { ok: true };
  }

  start(delayMs) {
    if (this.cfg.auth !== 'offline' || this.session) return;
    this.wantRun = true;
    clearTimeout(this.reconnectTimer);
    this.setState('connecting');
    this.reconnectTimer = setTimeout(() => this.connect(), delayMs || 0);
  }

  connect() {
    if (!this.wantRun || this.session) return;
    this.setState('connecting');
    const s = (this.session = new Session(this));
    try { s.start(); } catch (e) { this.onSessionEnd(s, 'start error: ' + e.message, {}); }
  }

  onSessionEnd(sess, reason, opts) {
    if (sess !== this.session) return;
    const stable = sess.booted && Date.now() - sess.startedAt > 90000;
    sess.destroy(reason);
    this.session = null;
    this.lastError = String(reason).slice(0, 200);
    this.log('Terputus:', this.lastError);
    this.emitEvent({ type: 'bot', text: 'Terputus: ' + this.lastError, alert: false });

    if (!this.wantRun) return this.setState('stopped');
    if (opts.fatal) {
      this.wantRun = false;
      this.emitEvent({ type: 'bot', text: 'Terdeteksi BAN. Auto-reconnect dihentikan.', alert: true });
      return this.setState('banned');
    }
    this.attempts = stable ? 0 : this.attempts + 1;
    const base = Math.min(300, 5 * 2 ** Math.min(this.attempts, 6));
    const delay = (base + Math.random() * 5) * 1000 * (opts.slow ? 2 : 1);
    this.nextRetryAt = Date.now() + delay;
    this.setState('reconnecting');
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => { this.reconnectTimer = null; this.connect(); }, delay);
  }

  stop() {
    this.wantRun = false;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    if (this.session) { this.session.destroy('stop'); this.session = null; }
    this.setState('stopped');
  }

  restart() {
    this.stop();
    this.attempts = 0;
    this.start(1500);
  }

  setFishing(on) {
    this.cfg.fishing = !!on;
    if (this.session) this.session.setFishing(!!on);
    this.env.saveConfig();
    this.hub.emit('status', this.status());
  }

  updateConfig(p) {
    if (p.mode && Object.hasOwn(MODES, p.mode)) this.cfg.mode = p.mode;
    if (p.viewDistance === null || p.viewDistance === '') this.cfg.viewDistance = null;
    else if (p.viewDistance != null) this.cfg.viewDistance = clamp(Math.round(Number(p.viewDistance)) || 3, 2, this.env.limits.maxViewDistance);
    const s = this.session;
    if (s && s.bot && !s.dead) {
      try { s.bot.setSettings({ viewDistance: this.viewDistance() }); } catch (_) {}
      if (s.watch) s.watch.reconfigure();
    }
    this.env.saveConfig();
    this.hub.emit('status', this.status());
  }

  getPlayers() { return this.session && this.session.watch ? this.session.watch.snapshot() : null; }
  getTab() { return this.session && this.session.tab ? this.session.tab.snapshot() : null; }
}

class Manager {
  constructor(env) {
    this.env = env;
    this.list = env.cfg.bots.map((b) => new BotInstance(b, env));
    env.store.setOwn(this.list.map((i) => i.cfg.username));
  }
  addBot(data) {
    const cfg = normalizeBot(data, data.name);
    const instance = new BotInstance(cfg, this.env);
    this.env.cfg.bots.push(cfg);
    try { this.env.saveConfig(); } catch (e) { this.env.cfg.bots.pop(); throw e; }
    this.list.push(instance);
    this.env.store.setOwn(this.list.map((bot) => bot.cfg.username));
    return instance;
  }
  startAll() {
    let i = 0;
    for (const b of this.list) if (b.cfg.enabled) b.start(i++ * 10000); // jeda agar tidak kena throttle
  }
  stopAll() { this.list.forEach((b) => b.stop()); }
  get(name) { return this.list.find((b) => b.name === name); }
  statusAll() { return this.list.map((b) => b.status()); }
}

module.exports = { Manager, BotInstance };
