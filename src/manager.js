'use strict';
const { settings } = require('./automation');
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
  get displayName() {
    if (this.cfg.auth !== 'microsoft') return this.name;
    return this.session?.profileName || this.cfg.profileName || 'Akun Microsoft · ' + this.name.slice(-4);
  }

  saveMicrosoftProfile(profileName) {
    if (profileName !== undefined && !/^[A-Za-z0-9_]{1,16}$/.test(profileName)) return;
    const previous = this.cfg.profileName;
    if (previous === profileName) return;
    this.cfg.profileName = profileName;
    try { this.env.saveConfig(); }
    catch {
      this.cfg.profileName = previous;
      this.log('Nama profil Minecraft gagal disimpan.');
    }
  }
  log(...a) { console.log(`[${this.name}]`, ...a); }

  viewDistance() {
    if(this.cfg.ely)return clamp(6,2,this.env.limits.maxViewDistance);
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
      ely:!!this.cfg.ely, observer:require('./observers').observerState(this),
      lobbyReady: !!(s?.booted && s.stayInLobby && !s.dead),
      name: this.name, displayName: this.displayName,
      username: this.cfg.auth === 'microsoft' ? s?.profileName || this.cfg.profileName : b?.username || this.cfg.username,
      state: this.state, wantRun: this.wantRun,
      mode: this.cfg.mode, modeLabel: MODES[this.cfg.mode].label,
      vd: this.viewDistance(), effVd: this.effectiveViewDistance(), maxVd: this.env.limits.maxViewDistance,
      fishing: this.cfg.fishing, fishingOn: !!(s && s.fishingEnabled && !s.manual && !s.macroControl), watch: this.cfg.watch,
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

  chat(text, styled, publicChat = false) {
    const visibleText = String(text ?? '').slice(0, 400);
    if (!visibleText.replace(/[\s\u200B-\u200D\u2060\uFEFF]/gu, '')) return;
    const e = { ts: Date.now(), text: visibleText, styled: styled?.slice(0, 1600) };
    if (publicChat) e.publicChat = true;
    this.chatBuf.push(e);
    if (this.chatBuf.length > 200) this.chatBuf.shift();
    this.emitEvent({ type: 'chat', ...e });
  }

  chatCooldownRemaining(now = Date.now()) {
    return Math.max(0, this.lastChatSend + 800 - now);
  }

  sendChat(text) {
    if(this.cfg.ely)return {ok:false,error:'ElyBot sedang mengendalikan chat'};
    const b = this.session && this.session.bot;
    if (!b?.entity || this.session.dead || !['lobby', 'survival', 'acid', 'fishing', 'manual'].includes(this.state)) return { ok: false, error: 'bot belum terhubung' };
    text = String(text || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 250);
    if (!text) return { ok: false, error: 'pesan kosong' };
    const t = Date.now();
    if (this.chatCooldownRemaining(t) > 0) return { ok: false, error: 'terlalu cepat' };
    this.lastChatSend = t;
    try { b.chat(text); } catch (e) { return { ok: false, error: this.session.redactPassword(e.message) }; }
    // command bisa berisi password -> jangan tampilkan argumennya
    const shown = text.startsWith('/') ? text.split(' ')[0] + (text.includes(' ') ? ' …' : '') : this.session.redactPassword(text);
    const e = { ts: t, text: shown, me: true };
    this.chatBuf.push(e);
    if (this.chatBuf.length > 200) this.chatBuf.shift();
    this.emitEvent({ type: 'sent', text: shown, ts: t });
    return { ok: true };
  }

  start(delayMs) {
    if (this.cfg.auth === 'disabled' || this.session) return;
    this.wantRun = true;
    this.refreshMinecraftToken = false;
    this.lastError = '';
    clearTimeout(this.cleanupTimer);
    this.cleanupTimer = null;
    clearTimeout(this.reconnectTimer);
    this.setState('connecting');
    this.reconnectTimer = setTimeout(() => { this.reconnectTimer = null; this.connect(); }, delayMs || 0);
  }

  connect() {
    if (!this.wantRun || this.session) return;
    this.setState('connecting');
    const s = (this.session = new Session(this));
    s.deviceOwner=this.deviceOwner;
    this.deviceOwner=null;
    try { s.start(); } catch (e) { this.onSessionEnd(s, 'start error: ' + e.message, {}); }
  }

  onSessionEnd(sess, reason, opts) {
    if (sess !== this.session) return;
    const stable = sess.booted && Date.now() - sess.startedAt > 90000;
    const deviceOwner = sess.deviceOwner;
    sess.destroy(reason);
    this.session = null;
    this.env.refreshOwn?.();
    this.lastError = String(reason).slice(0, 200);
    this.log('Terputus:', this.lastError);
    this.emitEvent({ type: 'bot', text: 'Terputus: ' + this.lastError, alert: false });

    const policy=settings(this.cfg);
    if(this.cfg.ely && this.env.ely?.unit(this).mode==='stop' && !opts.fatal)this.wantRun=false;
    if (!this.wantRun || opts.authFailed || (opts.javaRejected && this.refreshMinecraftToken) || (!opts.fatal && (!policy.reconnect || policy.paused || sess.emergencyStop ||
        (stable ? 0 : this.attempts) >= policy.retries))) {
      if(this.wantRun&&this.cfg.ely)this.env.ely?.halt(this,'Reconnect berhenti. Periksa akun dan batas percobaan.');
      this.wantRun = false;
      return this.setState('stopped');
    }
    if (opts.fatal) {
      if(this.cfg.ely)this.env.ely?.halt(this,'Akses ditolak server');
      this.wantRun = false;
      this.emitEvent({ type: 'bot', text: 'Terdeteksi BAN. Auto-reconnect dihentikan.', alert: true });
      this.env.scheduleTemporaryCleanup?.(this);
      return this.setState('banned');
    }
    if (opts.javaRejected) {
      this.refreshMinecraftToken = true;
      this.deviceOwner = deviceOwner;
      this.lastError = 'Server menolak sesi. Bot sedang memperbarui token Minecraft Java dan mencoba sekali lagi.';
    }
    this.attempts = stable ? 1 : this.attempts + 1;
    const base = Math.min(300, 5 * 2 ** Math.min(this.attempts, 6));
    const delay = (base + Math.random() * 5) * 1000 * (opts.slow ? 2 : 1);
    this.nextRetryAt = Date.now() + delay;
    this.setState('reconnecting');
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => { this.reconnectTimer = null; this.connect(); }, delay);
  }

  stop() {
    this.deviceOwner=null;
    this.wantRun = false;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    if (this.session) { this.session.destroy('stop'); this.session = null; }
    this.env.refreshOwn?.();
    this.setState('stopped');
    this.env.scheduleTemporaryCleanup?.(this);
  }

  restart() {
    this.stop();
    this.attempts = 0;
    this.start(1500);
  }

  setFishing(on) {
    if(this.cfg.ely)throw Error('Lepaskan mode ElyBot dahulu.');
    this.cfg.fishing = !!on;
    if (on && this.cfg.automation) this.cfg.automation.hit=false;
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
    env.refreshOwn = () => this.refreshOwn();
    this.refreshOwn();
    env.scheduleTemporaryCleanup = (instance) => this.scheduleTemporaryCleanup(instance);
    for (const instance of this.list) this.scheduleTemporaryCleanup(instance);
  }
  addBot(data) {
    const cfg = normalizeBot(data, data.name);
    const instance = new BotInstance(cfg, this.env);
    this.env.cfg.bots.push(cfg);
    try { this.env.saveConfig(); } catch (e) { this.env.cfg.bots.pop(); throw e; }
    this.list.push(instance);
    this.scheduleTemporaryCleanup(instance);
    this.refreshOwn();
    return instance;
  }
  scheduleTemporaryCleanup(instance) {
    if (!instance.cfg.temporary || instance.cleanupTimer) return;
    instance.cleanupTimer = setTimeout(() => {
      instance.cleanupTimer = null;
      if (instance.wantRun || instance.session || instance.reconnectTimer) return;
      try { this.removeBot(instance); }
      catch (error) { instance.log('Gagal menghapus bot sementara:', error.message); this.scheduleTemporaryCleanup(instance); }
    }, 15 * 60 * 1000);
    instance.cleanupTimer.unref();
  }

  removeBot(instance) {
    if(instance.cfg.ely) throw Error('Lepaskan mode ElyBot sebelum menghapus.');
    const index = this.list.indexOf(instance);
    if (index < 0) return false;
    const configs = this.env.cfg.bots;
    const configIndex = configs.indexOf(instance.cfg);
    configs.splice(configIndex, 1);
    try { this.env.saveConfig(); }
    catch (error) { configs.splice(configIndex, 0, instance.cfg); throw error; }
    instance.stop();
    require('./account-cache').clearAccount(instance.cfg);
    clearTimeout(instance.cleanupTimer);
    instance.cleanupTimer = null;
    this.list.splice(index, 1);
    this.refreshOwn();
    return true;
  }

  refreshOwn() {
    this.env.store.setOwn(this.list.flatMap(bot => {
      if (bot.cfg.auth === 'offline') return [bot.cfg.username];
      const profile = bot.session?.profileName;
      return profile ? [profile] : [];
    }));
  }

  startAll() {
    let i = 0;
    for (const b of this.list) if (b.cfg.ely ? this.ely?.resumeOnBoot(b) : b.cfg.enabled) b.start(i++ * 10000); // jeda agar tidak kena throttle
  }
  stopAll() { this.list.forEach((b) => b.stop()); }
  get(name) { return this.list.find((b) => b.name === name); }
  statusAll() { return this.list.map((b) => b.status()); }
}

module.exports = { Manager, BotInstance };
