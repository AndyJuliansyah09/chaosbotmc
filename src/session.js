'use strict';
// Satu sesi koneksi = satu objek mineflayer. Setelah putus, semuanya dibuang & dibuat baru (anti-leak).
const mineflayer = require('mineflayer');
const path = require('node:path');
const { FILE } = require('./config');
const tcpDns = require('minecraft-protocol/src/client/tcp_dns');
const { attachResourceIcons } = require('./resource-icons');
const { formatMinecraftChat, isPublicMinecraftChat } = require('./minecraft-chat');
const { attachTab, attachWatch } = require('./monitor');
const { startFishing } = require('./fishing');
const {installMacroDialog} = require('./macro-dialog');
const { goToSurvival } = require('./lobby');

const observeBase = require('./base-watch');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Ambil teks dari alasan kick (JSON chat / NBT) tanpa library tambahan
function kickText(reason) {
  try {
    const s = typeof reason === 'string' ? reason : JSON.stringify(reason);
    const parts = [];
    const re = /"(?:text|value)":"((?:[^"\\]|\\.)*)"/g;
    let m;
    while ((m = re.exec(s))) {
      try { parts.push(JSON.parse('"' + m[1] + '"')); } catch (_) { parts.push(m[1]); }
    }
    return (parts.join(' ').trim() || s).slice(0, 200);
  } catch (_) {
    return 'unknown';
  }
}

class Session {
  constructor(inst) {
    this.inst = inst;
    this.bot = null;
    this.dead = false;
    this.startedAt = Date.now();
    this.tab = null;
    this.watch = null;
    this.fisher = null;
    this.fishingEnabled = inst.cfg.fishing;
    this.booted = false;
    this.manual = false;
    this.authSent = false;
    this.authResolve = null;
    this.authDone = new Promise((r) => { this.authResolve = r; });
  }

  log(...a) { this.inst.log(...a); }

  start() {
    const { server, cfg } = this.inst;
    this.serverPassword = this.inst.env.passwordFor ? this.inst.env.passwordFor(cfg) : cfg.password;
    if (cfg.auth === 'disabled') throw new Error('Metode login ini dinonaktifkan.');
    const microsoft = cfg.auth === 'microsoft';
    const target = { host: server.host, port: server.port };
    if (microsoft) tcpDns(null, target);
    const bot = (this.bot = mineflayer.createBot({
      host: server.host,
      port: server.port,
      username: microsoft ? cfg.authId : cfg.username,
      auth: cfg.auth,
      ...(microsoft ? {
        profilesFolder: path.join(path.dirname(FILE), 'data', 'microsoft'),
        connect: (client) => { if (!this.dead) target.connect(client); },
        onMsaCode: (challenge) => {
          if (this.dead || !/^[A-Z0-9-]{4,20}$/i.test(challenge.user_code)) return;
          const url = URL.parse(challenge.verification_uri);
          if (!url) return;
          if (url.protocol !== 'https:' || !['microsoft.com', 'www.microsoft.com', 'login.live.com'].includes(url.hostname)) return;
          this.deviceCode = { code: challenge.user_code, url: url.href, expires: Date.now() + Number(challenge.expires_in || 900) * 1000 };
          this.inst.setState('microsoft');
        },
      } : {}),
      version: server.version || undefined,
      plugins: {macroDialog:installMacroDialog},
      viewDistance: this.inst.viewDistance(),
      hideErrors: true,
      checkTimeoutInterval: 60000,
      colorsEnabled: false,
    }));

    if (microsoft) {
      bot._client.once('session', ({ selectedProfile }) => {
        if (this.dead) return;
        this.profileName = selectedProfile?.name;
        this.deviceCode = null;
        this.inst.env.refreshOwn?.();
        this.inst.setState('connecting');
      });
    }
    attachResourceIcons(bot, this);
    observeBase(this);
    bot.on('message', (component, pos) => {
      if (this.dead || pos === 'game_info') return;
      const styledComponent = component.unsigned || component;
      const { text: msg, styled } = formatMinecraftChat(styledComponent.json, bot.registry.language);
      const plain = this.redactPassword(msg);
      const publicChat = this.booted && plain === msg && isPublicMinecraftChat(server.host, plain, styledComponent.json);
      this.inst.chat(plain, plain === msg ? styled : undefined, publicChat);
      if (pos === 'system') this.handleAuth(msg);
    });
    bot.on('kicked', (reason) => {
      if (this.dead) return;
      const text = this.redactPassword(kickText(reason));
      this.inst.onSessionEnd(this, 'kicked: ' + text, {
        fatal: /\bban(ned)?\b|dibanned|diblokir/i.test(text),
        slow: /already|sudah online|throttl|terlalu cepat/i.test(text),
      });
    });
    bot.on('end', (r) => { if (!this.dead) this.inst.onSessionEnd(this, 'end: ' + this.redactPassword(r), {}); });
    bot.on('error', (error) => {
      if (this.dead) return;
      if (microsoft && !this.profileName) {
        this.deviceCode = null;
        this.inst.onSessionEnd(this, 'Login Microsoft gagal atau kedaluwarsa. Sambungkan lagi untuk kode baru.', { authFailed: true });
        return;
      }
      this.log('error:', this.redactPassword(error?.message));
    });
    bot.once('spawn', () => this.boot().catch((e) => {
      if (!this.dead) this.inst.onSessionEnd(this, 'boot error: ' + this.redactPassword(e.message), {});
    }));
  }

  redactPassword(value) {
    const text = String(value ?? '');
    return this.serverPassword ? text.split(this.serverPassword).join('[disembunyikan]') : text;
  }

  handleAuth(msg) {
    if (!this.serverPassword || this.manual || this.authSent || this.booted ||
        Date.now() - this.startedAt > 45000) return;
    if (!/\/login\s+(?:<[^>]*>|\[[^\]]*\]|password\b|kata sandi\b|sandi\b)/i.test(msg)) return;
    this.authSent = true;
    this.bot.chat('/login ' + this.serverPassword);
    this.authResolve();
  }

  async boot() {
    const { cfg, server } = this.inst;
    const bot = this.bot;
    this.log(`Spawn di ${server.host}:${server.port} sebagai ${bot.username}`);
    this.inst.setState('lobby');
    this.tab = attachTab(bot, this.inst.ctx);

    if (this.serverPassword) await Promise.race([this.authDone, sleep(20000)]);
    await sleep(3000);
    if (this.dead) return;

    if (cfg.lobby.enabled) {
      const enteredSurvival = await goToSurvival(bot, {
        hotbar: cfg.lobby.hotbar,
        slot: cfg.lobby.slot,
        expectItem: cfg.fishing ? 'fishing_rod' : null,
        debug: !!cfg.debug,
        log: (...a) => this.log(...a),
        dead: () => this.dead,
      });
      if (this.dead) return;
      if (!enteredSurvival) {
        this.inst.onSessionEnd(this, 'Gagal memastikan perpindahan dari lobi.', {});
        return;
      }
    }

    if (cfg.watch) this.watch = attachWatch(bot, this.inst.ctx);
    this.booted = true;
    this.inst.setState('survival');
    if (cfg.fishing) this.startFisher();
    this.log('Siap. ' + (cfg.fishing ? 'Memancing dimulai.' : 'Mode pantau.'));
  }

  startFisher() {
    if (this.fisher || !this.bot) return;
    this.fisher = startFishing(this.bot, {
      cfg: this.inst.cfg.fishingOpts,
      log: (...a) => this.log(...a),
      alive: () => !this.dead,
      enabled: () => this.fishingEnabled && !this.manual && !this.macroControl && !this.macroEating && !this.dead,
      autoEatAllowed: () => this.macroAutoEat === undefined,
      onCast: active => { this.casting = active; },
      onCaught: () => this.inst.caught++,
    });
    if (!this.manual) this.inst.setState(this.fishingEnabled ? 'fishing' : 'survival');
  }

  setFishing(on) {
    this.fishingEnabled = on;
    if (on && !this.fisher && this.booted) this.startFisher();
    if (!on && this.fisher) this.fisher.wake();
    if (this.fisher && !this.manual) this.inst.setState(on ? 'fishing' : 'survival');
  }

  async setManual(on) {
    this.manual = on;
    if (on) {
      const stopped = this.stopMacros?.();
      this.fisher?.wake();
      if (this.bot?.usingHeldItem) this.bot.deactivateItem();
      await Promise.all([stopped,this.fisher?.idle()]);
    }
    if (this.booted && !this.dead) this.inst.setState(this.manual ? 'manual' : this.fishingEnabled ? 'fishing' : 'survival');
  }

  destroy(reason) {
    if (this.dead) return;
    this.dead = true;
    this.fisher?.wake();
    try { this.watch && this.watch.stop(); } catch (_) {}
    try { this.tab && this.tab.stop(); } catch (_) {}
    const bot = this.bot;
    this.bot = null;
    this.watch = this.tab = this.fisher = null;
    if (bot) {
      try { bot.end(reason || 'destroy'); } catch (_) {}
      setTimeout(() => {
        try { bot.removeAllListeners(); } catch (_) {}
        try { bot._client && bot._client.removeAllListeners(); } catch (_) {}
      }, 1500);
    }
  }
}

module.exports = { Session };
