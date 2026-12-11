'use strict';
const crypto = require('crypto');

const CATEGORIES = ['unknown', 'custom_weapon', 'grief', 'watch', 'invisible', 'bot'];
const JID = /^(?:\d{8,15}@c\.us|\d{1,20}@lid)$/;
const GROUP = /^\d+(?:-\d+)?@g\.us$/;
function phoneId(value) {
  if (typeof value !== 'string') return '';
  const id = value.replace(/@s\.whatsapp\.net$/, '@c.us').replace(/:\d+(?=@)/, '');
  return JID.test(id) ? id : '';
}

function whatsappSender(payload) {
  const data = payload._data;
  const chat = [payload.from, data?.key?.remoteJid, data?.Info?.Chat].find(id => GROUP.test(id));
  const candidates = chat ? [
    payload.participant, payload.author, data?.author, data?.key?.participant, data?.Info?.Sender,
    payload.participantAlt, data?.key?.participantAlt, data?.Info?.SenderAlt,
  ] : [payload.from];
  const [participant, ...alternates] = [...new Set(candidates.map(phoneId).filter(Boolean))];
  return { from: chat || phoneId(payload.from), participant, participantAlt: alternates.find(id => id.endsWith('@c.us')) };
}

const TTL = 10 * 60 * 1000;
const digest = (value) => crypto.createHash('sha256').update(value).digest('hex');

function createMembers({ cfg, manager, notify, saveConfig }) {
  const settings = cfg.members;
  const links = new Map();
  const messages = new Map();
  const cooldowns = new Map();
  const hmacKey = process.env.BOTMC_WAHA_HMAC_KEY || '';
  const keyHex = process.env.BOTMC_MEMBER_KEY || '';
  const key = /^[a-f\d]{64}$/i.test(keyHex) ? Buffer.from(keyHex, 'hex') : null;
  const origin = settings.enabled && settings.publicUrl ? new URL(settings.publicUrl) : null;
  const localPreview = process.env.BOTMC_LOCAL_WAHA === '1' &&
    origin?.protocol === 'http:' && origin.hostname === 'localhost' &&
    Number(origin.port) === settings.publicPort && settings.publicPort > 0;
  if (settings.enabled && (!origin || (origin.protocol !== 'https:' && !localPreview) || origin.username || origin.password ||
      origin.pathname !== '/' || origin.search || origin.hash || hmacKey.length < 32 || !key || !cfg.notify.whatsappUrl)) {
    throw new Error('Tahap 2 perlu publicUrl HTTPS, URL WAHA, BOTMC_WAHA_HMAC_KEY dan BOTMC_MEMBER_KEY.');
  }

  const account = (id) => settings.accounts.find((a) => a.enabled !== false &&
    (a.id === id || (Array.isArray(a.aliases) && a.aliases.includes(id))));
  const knownAccount = (id) => settings.accounts.find((a) => a.id === id || a.aliases?.includes(id));
  const deathGroup = () => [settings.deathGroup, cfg.notify.whatsappChatId].find(id => GROUP.test(id));
  let onlinePlayers = () => [];
  const recentDeaths = new Map();

  function persist(target, key, value) {
    const old = target[key];
    target[key] = value;
    try { saveConfig(); } catch (error) { target[key] = old; throw error; }
  }

  function deathSettings(actor) {
    return {
      enabled: settings.deathEnabled !== false,
      configured: !!deathGroup(),
      players: onlinePlayers(),
      selected: account(actor.id)?.deathPlayers || [],
    };
  }

  function setNotifyPlayer(member, kind, input, on) {
    if (!member || typeof input !== 'string' || !/^\.?[A-Za-z0-9_]{1,16}$/.test(input) || typeof on !== 'boolean') {
      throw new Error('Nama player tidak valid.');
    }
    const name = input.toLowerCase();
    const key = kind === 'death' ? 'deathPlayers' : 'onlinePlayers';
    const players = new Set(member[key] || []);
    if (players.has(name) === on) return false;
    if (on) players.add(name); else players.delete(name);
    persist(member, key, [...players]);
    return true;
  }

  function updateDeath(actor, body) {
    if (Object.hasOwn(body, 'enabled')) {
      if (!actor.admin || typeof body.enabled !== 'boolean') throw new Error('Status Death Notify hanya bisa diubah admin.');
      persist(settings, 'deathEnabled', body.enabled);
    } else {
      setNotifyPlayer(account(actor.id), 'death', body.player, body.on);
    }
    return deathSettings(actor);
  }

  async function notifyPlayer(kind, player, text) {
    const chatId = deathGroup();
    if ((kind === 'death' && settings.deathEnabled === false) || !chatId || !cfg.notify.whatsappUrl) return;
    const key = kind === 'death' ? 'deathPlayers' : 'onlinePlayers';
    const mentions = [...new Set(settings.accounts.filter(member => member.enabled !== false &&
      member[key]?.includes(player.toLowerCase()) && JID.test(member.id)).map(member => member.id))];
    if (!mentions.length) return;
    const now = Date.now();
    for (const [message, ts] of recentDeaths) if (now - ts > 1000) recentDeaths.delete(message);
    if (kind === 'death') {
      if (recentDeaths.has(text)) return;
      recentDeaths.set(text, now);
    }
    await notify.sendWhatsApp(chatId, text.replace(/@/g, '@\u200b') + '\n' +
      mentions.map(id => '@' + id.split('@')[0]).join(' '), { mentions, linkPreview: false });
  }

  const owns = (actor, bot) => !!bot && (actor.admin || (!!account(actor.id) && bot.cfg.owner === actor.id));
  const list = (actor) => manager.list.filter((bot) => owns(actor, bot));
  const seal = (password, name) => {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(name));
    const data = Buffer.concat([cipher.update(password, 'utf8'), cipher.final()]);
    return [iv, cipher.getAuthTag(), data].map((v) => v.toString('hex')).join(':');
  };
  const passwordFor = (bot) => {
    if (!bot.passwordEnc) return bot.password;
    const [iv, tag, data] = bot.passwordEnc.split(':').map((v) => Buffer.from(v, 'hex'));
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(Buffer.from(bot.name));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  };
  function expire(map) {
    const now = Date.now();
    for (const [id, value] of map) if (value.exp <= now) map.delete(id);
  }

  async function backendLink(method, body) {
    const result = await fetch('http://127.0.0.1:3017/links', {
      method, headers: { 'content-type': 'application/json', 'x-botmc-token': process.env.BOTMC_BACKEND_TOKEN },
      body: JSON.stringify(body), signal: AbortSignal.timeout(5000),
    });
    if (!result.ok) throw new Error('Backend tautan login tidak tersedia.');
    if (result.status !== 204) return result.json();
  }

  async function redeem(raw) {
    if (typeof raw !== 'string' || !/^[\w-]{43}$/.test(raw)) return null;
    const id = digest(raw);
    const link = process.env.BOTMC_BACKEND_TOKEN ? await backendLink('DELETE', { digest: id }) : links.get(id);
    if (!link || link.exp <= Date.now()) { links.delete(id); return null; }
    const member = account(link.id);
    if (!member || (member.revision || 0) !== link.revision) { links.delete(id); return null; }
    links.delete(id);
    return { id: link.id, menu: link.menu, revision: member.revision || 0 };
  }

  function updateAccount(body) {
    const id = String(body.id || '');
    if (!JID.test(id)) throw new Error('Masukkan ID WhatsApp yang valid.');
    const index = settings.accounts.findIndex((a) => a.id === id);
    const old = settings.accounts[index];
    const member = { ...old, id, enabled: body.enabled !== false, premium: body.premium === true,
      revision: (old?.revision || 0) + 1 };
    if (typeof body.whatsappAdmin === 'boolean') member.whatsappAdmin = body.whatsappAdmin;
    delete member.webPassword;
    if (old) settings.accounts[index] = member;
    else settings.accounts.push(member);
    try { saveConfig(); } catch (e) {
      if (old) settings.accounts[index] = old;
      else settings.accounts.pop();
      throw e;
    }
    return { ok: true };
  }

  function add(actor, body) {
    const owner = actor.admin ? String(body.owner || '').trim() : actor.id;
    if (owner && !account(owner)) throw new Error('Member tidak aktif.');
    if (manager.list.length >= settings.maxBots) throw new Error('Batas total bot tercapai.');
    if (owner && list({ id: owner }).length >= settings.maxPerMember) throw new Error('Kuota bot member tercapai.');
    const name = String(body.name || '');
    const auth = body.auth || 'offline';
    const username = auth === 'offline' ? String(body.username || name).trim() : name;
    const password = body.password ?? '';
    if (!['offline', 'microsoft'].includes(auth) || typeof password !== 'string' ||
        !/^[A-Za-z0-9_-]{1,24}$/.test(name) || Object.hasOwn(Object.prototype, name) ||
        (auth === 'offline' && !/^[A-Za-z0-9_]{3,16}$/.test(username)) || password.length > 128 || /\s/.test(password)) {
      throw new Error('Periksa nama bot, tipe akun, username Offline, dan password server.');
    }
    if (manager.list.some((bot) => bot.name.toLowerCase() === name.toLowerCase() ||
        (auth === 'offline' && bot.cfg.auth === 'offline' && bot.cfg.username.toLowerCase() === username.toLowerCase()))) {
      throw new Error('Nama bot atau akun sudah digunakan.');
    }
    return manager.addBot({ name, username, owner, auth, enabled: false, mode: 'eco',
      passwordEnc: password ? seal(password, name) : '', viewDistance: 3, temporary: body.temporary === true || body.temporary === 'on' });
  }

  function resetBotPassword(actor, bot, password) {
    if (!actor.admin || !owns(actor, bot) || bot.cfg.auth === 'disabled') throw new Error('Bot tidak tersedia.');
    if (typeof password !== 'string' || password.length > 128 || /\s/.test(password)) throw new Error('Password tidak valid.');
    const before = { password: bot.cfg.password, passwordEnc: bot.cfg.passwordEnc };
    bot.cfg.password = '';
    bot.cfg.passwordEnc = password ? seal(password, bot.name) : '';
    try { saveConfig(); } catch (e) { Object.assign(bot.cfg, before); throw e; }
  }

  function control(actor, name, action) {
    const bot = manager.get(name);
    if (!owns(actor, bot)) throw new Error('Bot tidak ditemukan.');
    if (bot.cfg.auth === 'disabled') throw new Error('Metode login bot lama dinonaktifkan.');
    switch (action) {
      case 'start': if (!bot.wantRun) { bot.attempts = 0; bot.start(0); } break;
      case 'stop': bot.stop(); break;
      case 'restart': bot.restart(); break;
      case 'fish-on': bot.setFishing(true); break;
      case 'fish-off': bot.setFishing(false); break;
      default: throw new Error('Aksi tidak dikenal.');
    }
    return bot.status();
  }

  async function webhook(raw, headers) {
    const sig = headers['x-webhook-hmac'];
    if (!settings.enabled || typeof sig !== 'string' || !/^[\da-f]{128}$/i.test(sig) ||
        !crypto.timingSafeEqual(Buffer.from(sig, 'hex'), crypto.createHmac('sha512', hmacKey).update(raw).digest())) return false;
    const event = JSON.parse(raw);
    const p = event.payload;
    if (event.event !== 'message' || event.session !== (cfg.notify.whatsappSession || 'default') ||
        !p || p.fromMe !== false || typeof p.id !== 'string' || !p.id || typeof p.body !== 'string' || p.body.length > 300) return true;
    const { from, participant: sender, participantAlt } = whatsappSender(p);
    const group = GROUP.test(from);
    const identity = knownAccount(sender) || (participantAlt && knownAccount(participantAlt));
    const member = identity?.enabled !== false ? identity : undefined;
    const match = /^b!(register|help|groupset|notify|webme|mybot|web|tagme|status|bots|add|control|players|log)(?:\s+(.*))?$/i.exec(p.body.trim());
    if (!match || !JID.test(sender)) return true;
    const cmd = match[1].toLowerCase();
    const id = member?.id || sender;
    expire(messages);
    expire(cooldowns);
    if (messages.has(p.id)) return true;
    messages.set(p.id, { exp: Date.now() + TTL });
    if (cmd !== 'notify') {
      const key = id + ':' + cmd;
      if (cooldowns.has(key)) return true;
      cooldowns.set(key, { exp: Date.now() + 1500 });
    }
    const [arg, action] = (match[2] || '').toLowerCase().split(/\s+/);
    const actor = { id };
    let reply;
    let replyTo = group ? from : sender;
    let linkId;
    try {
      if (cmd === 'register') {
        if (member) reply = 'Nomor ini sudah terdaftar.';
        else if (identity) reply = 'Akun dinonaktifkan. Hubungi admin BotMC.';
        else {
          persist(settings, 'accounts', [...settings.accounts, { id: sender, enabled: true, premium: false }]);
          reply = 'Nomor terdaftar. Kirim b!help untuk melihat command.';
        }
      } else if (!member) {
        reply = 'Daftarkan nomor dulu dengan b!register.';
      } else if (cmd === 'help') {
        reply = [
          '*BotMC | Command WhatsApp*',
          'b!register — Cek registrasi nomor',
          'b!notify death <player> — Pantau kematian player',
          'b!notify online <player> — Pantau saat player masuk tablist',
          'Tambahkan off untuk mematikan pantauan player.',
          'b!web, b!webme, b!mybot — Buka dashboard atau My Bot',
          'b!status, b!bots, b!add, b!players, b!log',
          'b!control <bot> <start|stop|restart|fish-on|fish-off>',
          'b!tagme <kategori> [on|off]',
          ...(member.whatsappAdmin ? ['b!groupset — Jadikan grup saat ini tujuan Death Notify'] : []),
        ].join('\n');
      } else if (cmd === 'groupset') {
        if (!member.whatsappAdmin) reply = 'Hanya admin BotMC yang bisa mengatur grup.';
        else if (!group) reply = 'Jalankan b!groupset di grup tujuan.';
        else {
          persist(settings, 'deathGroup', from);
          reply = 'Grup ini disimpan sebagai tujuan Death Notify.';
        }
      } else if (cmd === 'notify') {
        const [, input, mode, extra] = (match[2] || '').trim().split(/\s+/);
        const player = input?.replace(/\\_/g, '_');
        if (!['death', 'online'].includes(arg) || !player || extra || (mode && mode.toLowerCase() !== 'off')) {
          reply = 'Gunakan b!notify <death|online> <player> [off]';
        } else {
          const on = !mode;
          const changed = setNotifyPlayer(member, arg, player, on);
          const title = arg === 'death' ? 'Death Notify' : 'Online Notify';
          const state = on ? 'aktif' : 'nonaktif';
          reply = title + ' untuk ' + player + (changed ? ' sekarang ' : ' sudah ') + state + '.';
        }
      } else if (cmd === 'web') {
        reply = [
          '*BotMC | Dashboard publik*',
          '',
          'Lihat status server dan aktivitas pemain.',
          new URL('/member?view=home', origin).href,
          '',
          'Untuk membuka My Bot, kirim *b!webme* atau *b!mybot*.',
          ...(localPreview ? ['', 'Tautan lokal ini dibuka dari komputer yang menjalankan BotMC.'] : []),
        ].join('\n');
      } else if (['webme', 'mybot', 'add', 'players', 'log'].includes(cmd)) {
        const rawToken = crypto.randomBytes(32).toString('base64url');
        const menu = ['webme', 'mybot', 'add'].includes(cmd) ? 'alt' : 'dashboard';
        expire(links);
        linkId = digest(rawToken);
        if (process.env.BOTMC_BACKEND_TOKEN) {
          await backendLink('POST', { digest: linkId, member: id, menu, revision: member.revision || 0 });
        } else {
          for (const [key, link] of links) if (link.id === id && link.menu === menu) links.delete(key);
          links.set(linkId, { id, menu, revision: member.revision || 0, exp: Date.now() + TTL });
        }
        const destination = menu === 'alt' ? 'Bot Saya' : 'Dashboard BotMC';
        const loginPath = menu === 'alt' ? '/bot-login' : '/member-login';
        const loginUrl = new URL(loginPath, origin);
        loginUrl.hash = rawToken;
        replyTo = sender;
        const command = menu === 'alt' ? 'b!webme* atau *b!mybot' : cmd;
        reply = [
          '*BotMC | Masuk ke ' + destination + '*',
          '',
          'Buka tautan ini, lalu tekan *Masuk*.',
          loginUrl.href,
          '',
          'Tautan ini hanya bisa dipakai sekali dan berlaku 10 menit.',
          'Kalau sudah kedaluwarsa, kirim *' + command + '* lagi.',
          ...(localPreview ? ['', 'Tautan lokal ini dibuka dari komputer yang menjalankan BotMC.'] : []),
        ].join('\n');
      } else if (cmd === 'tagme') {
        if (!CATEGORIES.includes(arg) || !['', 'on', 'off', undefined].includes(action)) {
          reply = 'Gunakan b!tagme <' + CATEGORIES.join('|') + '> [on|off]';
        } else {
          const old = member.tags;
          const tags = new Set(old || []);
          const on = action ? action === 'on' : !tags.has(arg);
          if (on) tags.add(arg); else tags.delete(arg);
          member.tags = [...tags];
          try { saveConfig(); } catch (e) { member.tags = old; throw e; }
          reply = 'Mention ' + arg + (on ? ' aktif.' : ' nonaktif.');
        }
      } else if (cmd === 'control') {
        const name = (match[2] || '').trim().split(/\s+/)[0];
        reply = name && action ? control(actor, name, action).state : 'Gunakan b!control <bot> <start|stop|restart|fish-on|fish-off>';
      } else {
        reply = list(actor).map((bot) => bot.name + ': ' + bot.state).join('\n') || 'Anda belum punya bot.';
      }
    } catch (e) { reply = e.message; }
    try {
      await notify.sendWhatsApp(replyTo, reply.slice(0, 1800), { linkPreview: false });
    } catch (e) {
      if (linkId && process.env.BOTMC_BACKEND_TOKEN) await backendLink('DELETE', { digest: linkId });
      else if (linkId) links.delete(linkId);
      // Leave the command marked as handled so webhook retries cannot repeat mutations.
      console.error('[members] Balasan WhatsApp gagal:', e.message);
    }
    return true;
  }

  return { settings, deathSettings, updateDeath, notifyPlayer,
    setOnlinePlayers: getPlayers => { onlinePlayers = getPlayers; },
    account, owns, list, passwordFor, redeem, updateAccount, add, resetBotPassword, control, webhook };
}

module.exports = { createMembers, whatsappSender };

