'use strict';
// Satu sesi koneksi = satu objek mineflayer. Setelah putus, semuanya dibuang & dibuat baru (anti-leak).
const mineflayer = require('mineflayer');
const {accountCache} = require('./account-cache');
const tcpDns = require('minecraft-protocol/src/client/tcp_dns');
const { attachResourceIcons } = require('./resource-icons');
const { formatMinecraftChat, isPublicMinecraftChat } = require('./minecraft-chat');
const { attachTab, attachWatch } = require('./monitor');
const { startFishing } = require('./fishing');
const {installMacroDialog} = require('./macro-dialog');
const { goToDestination, waitAny } = require('./lobby');
const { settings, pauseReason } = require('./automation');
const { lobbySteps } = require('./lobby-macro');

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

function onlineState(session) {
  if (session.stayInLobby) return 'lobby';
  return session.destination === 'Acid' ? 'acid' : 'survival';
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
    const steps = lobbySteps(inst.cfg.lobby, inst.cfg.auth);
    this.lobbyNodes=new Map(steps.map(step=>[step.type,step]));
    this.autoLogin = steps.some(step => step.type === 'Login');
    this.delay = steps.find(step => step.type === 'Wait')?.seconds ?? 0;
    this.destination = steps.find(step => step.type === 'Destination')?.server;
    if (this.lobbyNodes.has('Click slot')) this.destination='Menu';
    this.stayInLobby = Array.isArray(inst.cfg.lobby.steps) && !this.destination && !this.lobbyNodes.has('World change');
    this.automation = settings(inst.cfg);
    this.hit = !this.stayInLobby && this.automation.hit ? this.automation : null;
    this.fishingEnabled = !this.stayInLobby && !this.hit && inst.cfg.fishing;
    if (inst.cfg.owner && this.automation.eat!==null) {
      this.macroAutoEat={owner:inst.cfg.owner,enabled:this.automation.eat,food:this.automation.hunger};
    }
    if(inst.cfg.ely){this.hit=null;this.fishingEnabled=false;this.macroAutoEat=undefined;}
    this.booted = false;
    this.manual = false;
    this.authSent = false;
  }

  log(...a) { this.inst.log(...a); }

  start() {
    const { server, cfg } = this.inst;
    if (this.autoLogin) this.serverPassword = this.inst.env.passwordFor ? this.inst.env.passwordFor(cfg) : cfg.password;
    if (cfg.auth === 'disabled') throw new Error('Metode login ini dinonaktifkan.');
    const microsoft = cfg.auth === 'microsoft';
    const target = { host: server.host, port: server.port };
    if(cfg.proxy!=null)target.connect=require('./ely-proxy').proxyConnector(this,server,cfg.proxy);
    else if (microsoft) tcpDns(null, target);
    const bot = (this.bot = mineflayer.createBot({
      host: server.host,
      port: server.port,
      username: microsoft ? cfg.authId : cfg.username,
      auth: cfg.auth,
      ...(cfg.proxy!=null&&!microsoft?{connect:target.connect}:{}),
      ...(microsoft ? {
        profilesFolder: accountCache(cfg, () => !this.dead, this.inst.refreshMinecraftToken),
        connect: (client) => {
          if (this.dead) return;
          const session = client.session;
          if (!session?.accessToken || !session.selectedProfile?.id || !session.selectedProfile?.name) {
            throw Error('Sesi Minecraft Java tidak lengkap.');
          }
          target.connect(client);
        },
        onMsaCode: (challenge) => {
          if (this.dead) return;
          if (!this.deviceOwner || typeof challenge.user_code!=='string' || !/^[A-Z0-9-]{4,20}$/i.test(challenge.user_code)) {
            throw Error('Sambungkan akun melalui My Bot.');
          }
          const url = URL.parse(challenge.verification_uri);
          if (!url) throw Error('Alamat verifikasi tidak valid.');
          if (url.protocol !== 'https:' || !['microsoft.com', 'www.microsoft.com', 'login.live.com'].includes(url.hostname)) throw Error('Domain verifikasi tidak dikenali.');
          this.deviceCode = { code: challenge.user_code, expires: Date.now() + Math.min(900,Number(challenge.expires_in || 900)) * 1000 };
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
      bot._client.once('session', ({ accessToken, selectedProfile }) => {
        if (this.dead || !accessToken || !selectedProfile?.id || !selectedProfile.name) return;
        this.profileName = selectedProfile?.name;
        this.inst.saveMicrosoftProfile(this.profileName);
        this.deviceCode = null;
        this.inst.env.refreshOwn?.();
        this.inst.setState('connecting');
      });
    }
    require('./observers').bindWorld(this);
    this.inst.env.observers?.attach(this.inst,bot);
    if(cfg.ely)this.inst.env.ely?.bind(this);
    attachResourceIcons(bot, this);
    if(!cfg.ely)observeBase(this);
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
      if (/you are not logged into your minecraft account|velocity\.error\.online-mode-only|failed to verify username|invalid session/i.test(text)) {
        if (microsoft && !this.booted) {
          this.inst.onSessionEnd(this, 'Server menolak sesi Minecraft Java. Sambungkan ulang akun Microsoft jika masih gagal.', { javaRejected: true });
        } else if (!microsoft && !this.booted) {
          this.inst.onSessionEnd(this, 'Server meminta akun Minecraft Java terverifikasi. Tambahkan akun dengan tipe Microsoft, lalu pilih Sambungkan.', { authFailed: true });
        } else {
          this.inst.onSessionEnd(this, 'kicked: ' + text, { authFailed: true });
        }
        return;
      }
      this.inst.onSessionEnd(this, 'kicked: ' + text, {
        fatal: /\bban(ned)?\b|dibanned|diblokir/i.test(text),
        slow: /already|sudah online|throttl|terlalu cepat/i.test(text),
      });
    });
    bot.on('end', (reason) => {
      if (this.dead) return;
      if (microsoft && !this.booted && reason === 'encryptionLoginError') {
        this.inst.onSessionEnd(this, 'Layanan Minecraft menolak verifikasi sesi Java.', { javaRejected: true });
        return;
      }
      this.inst.onSessionEnd(this, 'end: ' + this.redactPassword(reason), {});
    });
    bot.on('error', (error) => {
      if (this.dead) return;
      if (microsoft && !this.profileName) {
        this.deviceCode = null;
        const message = /failed to obtain profile|owns minecraft/i.test(error?.message ?? '')
          ? 'Profil Minecraft Java tidak dapat diambil. Periksa akses Java Edition pada akun yang dipakai, lalu sambungkan ulang.'
          : 'Verifikasi Microsoft gagal atau kedaluwarsa. Pilih Sambungkan untuk mencoba lagi.';
        this.inst.onSessionEnd(this, message, { authFailed: true });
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
    if (this.dead || this.automation.paused || !this.autoLogin || !this.serverPassword || this.manual || this.authSent || this.booted ||
        Date.now() - this.startedAt > 45000) return;
    if (!/\/login\s+(?:<[^>]*>|\[[^\]]*\]|password\b|kata sandi\b|sandi\b)/i.test(msg)) return;
    this.sendServerLogin();
  }

  sendServerLogin() {
    if (this.dead || this.manual || this.automation.paused || !this.autoLogin || !this.serverPassword || this.authSent) return;
    this.bot.chat('/login ' + this.serverPassword);
    this.authSent = true;
  }

  async boot() {
    const { cfg, server } = this.inst;
    const bot = this.bot;
    this.log(`Spawn di ${server.host}:${server.port} sebagai ${bot.username}`);
    this.inst.setState('lobby');
    if (this.automation.paused) {
      this.stayInLobby=true;
      this.destination=undefined;
      this.fishingEnabled=false;
      this.hit=null;
    }
    this.tab = attachTab(bot, this.inst.ctx);

    if(cfg.ely && ['survival','resource','spawn'].includes(this.worldName) && !this.automation.paused) {
      this.destination=null; this.stayInLobby=false; this.lobbyNodes.clear();this.delay=0;
    } else this.sendServerLogin();
    if (this.delay) await sleep(this.delay * 1000);
    if (this.dead) return;

    const nodes=this.lobbyNodes;
    const hotbar=nodes.get('Hotbar')?.slot ?? cfg.lobby.hotbar;
    const requireWorld=nodes.has('World change');
    if (!this.manual && !this.automation.paused) {
      if (nodes.has('Command')) {
        const moved=requireWorld && !this.destination && waitAny(bot,['login','respawn'],15000);
        bot.chat(nodes.get('Command').text);
        if (moved && !await moved) this.stayInLobby=true;
      }
      if (!this.dead && !this.manual && !this.destination && nodes.has('Hotbar')) bot.setQuickBarSlot(hotbar);
    }
    if (this.dead) return;
    if (this.manual || this.automation.paused) {
      this.stayInLobby = true;
      this.fishingEnabled = false;
    } else if (this.destination) {
      const entered = await goToDestination(bot, {
        destination: this.destination,
        hotbar, requireWorld,
        slot: nodes.get('Click slot')?.slot ?? cfg.lobby.slot,
        expectItem: this.fishingEnabled ? 'fishing_rod' : null,
        debug: !!cfg.debug,
        log: (...a) => this.log(...a),
        dead: () => this.dead || this.manual || this.automation.paused,
      });
      if (this.dead) return;
      if (entered === 'stay' || this.manual || this.automation.paused) {
        this.stayInLobby = true;
        this.hit = null;
        this.fishingEnabled = false;
      } else if (!entered) {
        this.inst.onSessionEnd(this, 'Gagal memastikan perpindahan dari lobi.', {});
        return;
      }
    }

    if (nodes.has('Inventory') && !this.manual && !this.automation.paused) {
      const item=nodes.get('Inventory').item;
      const deadline=Date.now()+15000;
      while (!this.dead && !this.manual && !this.automation.paused && !bot.inventory.items().some(i=>i.name===item)) {
        if (Date.now()>=deadline) {
          this.log('Item konfirmasi belum muncul. Otomatisasi ditahan.');
          this.emergencyStop='Darurat · item konfirmasi belum muncul';
          break;
        }
        await sleep(250);
      }
    }
    if (this.dead) return;
    if (this.stayInLobby) { this.hit=null; this.fishingEnabled=false; }
    if (cfg.watch && !cfg.ely) this.watch = attachWatch(bot, this.inst.ctx);
    this.booted = true;
    this.inst.refreshMinecraftToken = false;
    this.inst.lastError = '';
    if (this.stayInLobby || this.manual) {
      this.inst.setState(this.manual ? 'manual' : 'lobby');
      this.log('Tetap di lobi. Kontrol tersedia.');
      return;
    }
    this.inst.setState(onlineState(this));
    if (this.fishingEnabled) this.startFisher();
    this.log('Siap. ' + (this.fishingEnabled ? 'Memancing dimulai.' : 'Mode pantau.'));
  }

  startFisher() {
    if (this.fisher || !this.bot) return;
    this.fishingOptions = {...this.inst.cfg.fishingOpts};
    this.fisher = startFishing(this.bot, {
      cfg: this.fishingOptions,
      log: (...a) => this.log(...a),
      alive: () => !this.dead,
      enabled: () => this.fishingEnabled && !this.hit && !this.manual && !this.macroControl && !this.macroEating &&
        !this.dead && !pauseReason(this) && this.bot.health>0 && !this.bot.currentWindow && !this.bot.inventory.selectedItem,
      autoEatAllowed: () => this.macroAutoEat === undefined,
      onCast: active => { this.casting = active; },
      onCaught: () => { this.inst.caught++; this.recordMetric?.('fish',1); },
    });
    if (!this.manual) this.inst.setState(this.fishingEnabled ? 'fishing' : onlineState(this));
  }

  setFishing(on) {
    if (on) this.hit=null;
    this.fishingEnabled = on;
    if (on && !this.fisher && this.booted) this.startFisher();
    this.fisher?.wake();
    if (this.fisher && !this.manual) this.inst.setState(on ? 'fishing' : onlineState(this));
  }

  async setManual(on) {
    if(on && this.inst?.cfg?.ely)throw Error('ElyBot mengendalikan penerbangan');
    this.manual = on;
    if (on) {
      const stopped = this.stopMacros?.();
      this.fisher?.wake();
      if (this.bot?.usingHeldItem) this.bot.deactivateItem();
      await Promise.all([stopped,this.fisher?.idle()]);
    }
    if (this.booted && !this.dead) this.inst.setState(this.manual ? 'manual' : this.fishingEnabled ? 'fishing' : onlineState(this));
  }

  destroy(reason) {
    if (this.dead) return;
    if(this.inst.cfg.ely)this.inst.env.ely?.detach(this);
    this.dead = true;
    this.deviceCode=null;
    this.deviceOwner=null;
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
