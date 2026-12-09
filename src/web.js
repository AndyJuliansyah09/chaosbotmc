'use strict';
// Dashboard admin privat dan listener member terpisah.
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const serverHome = require('./gokilcraft');
const terrain = require('./terrain');
const { createViewer, LIVE, itemIcon } = require('./viewer');
const { profileSkin } = require('./skins');
const { itemInfo } = require('./items');

function startWeb({ cfg, manager, hub, store, notify, hist, members }) {
  const PW = crypto.createHash('sha256').update(String(cfg.dashboard.password)).digest();
  const sessions = new Map(); // token -> expiry
  const clients = new Map();
  const publicPath = (name) => path.join(__dirname, '..', 'public', name);
  const themeVersion = crypto.createHash('sha256').update(fs.readFileSync(publicPath('glass.css'))).digest('hex').slice(0, 12);
  const page = (name) => fs.readFileSync(publicPath(name), 'utf8')
    .replace('href="/assets/glass.css"', 'href="/assets/glass.css?v=' + themeVersion + '"');
  const MEMBER_ADMIN = page('member.html');
  const MEMBER = MEMBER_ADMIN.replace(/<!-- admin-only -->[\s\S]*?<!-- \/admin-only -->/g, '');
  const MEMBER_LOGIN = page('member-login.html');
  const LOGIN = page('login.html');
  const assets = new Map([
    ['glass.css', 'text/css; charset=utf-8'],
    ['minecraft-chat.js', 'text/javascript; charset=utf-8'],
    ['home.js','text/javascript; charset=utf-8'], ['member-login.js', 'text/javascript; charset=utf-8'], ['gokil-icon.png','image/png'],
    ['terrain-atlas.png', 'image/png'], ['minimap.js', 'text/javascript; charset=utf-8'],
    ['firefly-wide.jpg', 'image/jpeg'], ['firefly-mobile.jpg', 'image/jpeg'],
  ]);
  const viewer = createViewer({ manager, members });
  const sessionCookie = (token, secure = false) =>
    'sid=' + token + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200' + (secure ? '; Secure' : '');
  function createSession(actor) {
    const now = Date.now();
    for (const [token, session] of sessions) if (session.exp <= now) sessions.delete(token);
    const token = crypto.randomBytes(24).toString('hex');
    sessions.set(token, { ...actor, exp: now + 43200000 });
    return token;
  }
  const fails = new Map(); // ip -> [timestamp gagal login]
  const allow = (cfg.dashboard.allowIps || []).map(String);
  const ipOf = (req) => String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  const privateRequest = (req) => ['127.0.0.1', '::1'].includes(ipOf(req)) &&
    /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(req.headers.host || '');
  const indexHtml = page('index.html');
  const INDEX = members.settings.enabled ? indexHtml : indexHtml.replace('<a href="/member">Kelola member</a>', '');

  const sys = () => {
    const m = process.memoryUsage();
    return {
      rssMB: Math.round(m.rss / 1048576), heapMB: Math.round(m.heapUsed / 1048576),
      freeMB: Math.round(os.freemem() / 1048576), totalMB: Math.round(os.totalmem() / 1048576),
      load: +os.loadavg()[0].toFixed(2), uptime: Math.round(process.uptime()),
    };
  };

  function snapshot() {
    const players = {}, tab = {}, chat = {};
    for (const b of manager.list) {
      players[b.name] = b.getPlayers();
      tab[b.name] = b.getTab();
      chat[b.name] = b.chatBuf;
    }
    return {
      bots: manager.statusAll(), players, tab, chat, wl: store.listWhitelist(),
      events: store.recent(200), sys: sys(), notify: { enabled: notify.enabled() },
    };
  }

  const sendTo = (res, name, data) => res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
  function broadcast(name, data) {
    if (!clients.size) return;
    const msg = `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const [r, token] of clients) {
      if (!sessionFor(token)?.admin) { r.end(); clients.delete(r); continue; }
      if (r.writableLength > 2e6) { r.destroy(); clients.delete(r); continue; }
      r.write(msg);
    }
    hub.clients = clients.size;
  }
  ['event', 'players', 'tab', 'status', 'wl'].forEach((n) => hub.on(n, (d) => broadcast(n, d)));
  setInterval(() => {
    if (!clients.size) return;
    broadcast('sys', sys());
    broadcast('statusAll', manager.statusAll());
    for (const r of clients.keys()) r.write(': ping\n\n');
  }, 5000).unref();

  const cookieOf = (req) => {
    const m = /(?:^|;\s*)sid=([a-f0-9]{48})/.exec(req.headers.cookie || '');
    return m ? m[1] : null;
  };
  function sessionFor(token) {
    const actor = sessions.get(token);
    if (!actor || actor.exp <= Date.now()) { sessions.delete(token); return null; }
    if (actor.admin) return actor;
    const member = members.settings.enabled && members.account(actor.id);
    if (member && (member.revision || 0) === actor.revision) return actor;
    sessions.delete(token);
    return null;
  }
  const pwOk = (p) => crypto.timingSafeEqual(crypto.createHash('sha256').update(String(p || '')).digest(), PW);

  function headers(extra) {
    return Object.assign({
      'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy':
        "default-src 'self'; img-src 'self' data: https://minotar.net https://mc-heads.net https://textures.minecraft.net; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
    }, extra);
  }
  const json = (res, code, obj) => {
    res.writeHead(code, headers({ 'Content-Type': 'application/json; charset=utf-8' }));
    res.end(JSON.stringify(obj));
  };
  function readBody(req, max = 4096, raw = false) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > max) { reject(new Error('terlalu besar')); req.destroy(); } else chunks.push(c);
      });
      req.on('end', () => {
        const data = Buffer.concat(chunks);
        try { resolve(raw ? data : JSON.parse(data.toString() || '{}')); } catch (_) { reject(new Error('json salah')); }
      });
      req.on('error', reject);
    });
  }

  const publicPages = new Set(['/', '/member', '/member-login', '/bot-login', '/hd', '/viewer']);
  const publicEndpoints = new Set([
    'POST /hooks/waha', 'POST /api/member-login', 'POST /api/logout',
    'GET /api/member/status', 'GET /api/member/home', 'GET /api/member/area-map',
    'GET /api/member/chat', 'GET /api/member/bot', 'POST /api/member/add',
    'POST /api/member/chat', 'POST /api/member/control', 'POST /api/member/delete',
  ]);
  const publicOrigin = members.settings.enabled ? new URL(members.settings.publicUrl).origin : null;

  async function handle(req, res, publicOnly) {
    const url = new URL(req.url, 'http://x');
    const route = req.method + ' ' + url.pathname;
    if (!publicOnly && !privateRequest(req)) {
      return json(res, 403, { error: 'Gunakan akses admin privat.' });
    }
    if (publicOnly) {
      const page = req.method === 'GET' && (publicPages.has(url.pathname) || url.pathname.startsWith('/assets/') || url.pathname.startsWith(LIVE));
      if (!page && !publicEndpoints.has(route)) return json(res, 404, { error: 'not found' });
      if (!page && req.method === 'POST' && route !== 'POST /hooks/waha' && req.headers.origin !== publicOrigin) {
        return json(res, 403, { error: 'Akses melalui alamat HTTPS BotMC.' });
      }
    }

    if (route === 'POST /hooks/waha') {
      if (!members.settings.enabled) return json(res, 404, {});
      let raw;
      try { raw = await readBody(req, 262144, true); } catch (_) { return json(res, 400, {}); }
      try {
        const ok = await members.webhook(raw, req.headers);
        return json(res, ok ? 200 : 401, { ok });
      } catch (e) {
        if (e instanceof SyntaxError) return json(res, 400, {});
        throw e;
      }
    }
    if (!publicOnly && allow.length && !allow.includes(ipOf(req))) { res.writeHead(403); return res.end('forbidden'); }
    if (req.method === 'GET' && url.pathname.startsWith('/assets/')) {
      const name = url.pathname.slice('/assets/'.length);
      if (!assets.has(name)) return json(res, 404, {});
      const file = fs.readFileSync(publicPath(name));
      res.writeHead(200, headers({
        'Content-Type': assets.get(name),
        'Cache-Control': name === 'glass.css' ? 'no-store' : 'private, max-age=300',
      }));
      return res.end(file);
    }
    const candidate = sessionFor(cookieOf(req));
    const actor = publicOnly && candidate?.admin ? null : candidate;
    if (req.method === 'GET' && (route === 'GET /hd' || route === 'GET /viewer' || url.pathname.startsWith(LIVE))) {
      if (!actor) { res.writeHead(303, headers({ Location: publicOnly ? '/member-login' : '/' })); return res.end(); }
      if (route === 'GET /hd' || (route === 'GET /viewer' && url.searchParams.has('bot'))) {
        const name = url.searchParams.get('bot');
        res.writeHead(303, headers({ Location: name ? LIVE + '?bot=' + encodeURIComponent(name) : '/viewer' }));
        return res.end();
      }
      if (url.pathname.startsWith(LIVE) && url.pathname !== LIVE) {
        return viewer.serveAsset(req, res, url.pathname.slice(LIVE.length), headers);
      }
      res.writeHead(200, headers({ 'Content-Type': 'text/html; charset=utf-8' }));
      return res.end(viewer.page(actor, url.pathname === LIVE ? url.searchParams.get('bot') : null));
    }
    if ((route === 'GET /member-login' || route === 'GET /bot-login') && members.settings.enabled) {
      res.writeHead(200, headers({
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      }));
      return res.end(MEMBER_LOGIN);
    }
    if (route === 'POST /api/member-login' && members.settings.enabled) {
      if (req.headers['x-requested-with'] !== 'dash') return json(res, 403, {});
      const body = await readBody(req).catch(() => null);
      if (!body || Object.keys(body).some(field => field !== 'token')) {
        return json(res, 400, { error: 'Login hanya menerima token WhatsApp.' });
      }
      const member = members.redeem(body.token);
      if (!member) return json(res, 401, { error: 'Link tidak berlaku. Minta link baru lewat WhatsApp.' });
      const token = createSession(member);
      res.writeHead(200, headers({ 'Content-Type': 'application/json', 'Set-Cookie': sessionCookie(token, true) }));
      return res.end('{"ok":true}');
    }
    if (route === 'GET /member' && members.settings.enabled) {
      if (!actor) {
        const login = url.searchParams.get('view') === 'bots' ? '/bot-login' : '/member-login';
        res.writeHead(303, headers({ Location: login, 'Cache-Control': 'no-store' }));
        return res.end();
      }
      res.writeHead(200, headers({ 'Content-Type': 'text/html; charset=utf-8' }));
      return res.end(actor.admin ? MEMBER_ADMIN : MEMBER);
    }
    if (route === 'GET /login') {
      res.writeHead(200, headers({ 'Content-Type': 'text/html; charset=utf-8' }));
      return res.end(LOGIN);
    }
    if (route === 'GET /') {
      if (publicOnly || (actor && !actor.admin)) {
        res.writeHead(303, headers({ Location: '/member' }));
        return res.end();
      }
      res.writeHead(200, headers({ 'Content-Type': 'text/html; charset=utf-8' }));
      return res.end(actor?.admin ? INDEX : LOGIN);
    }
    if (route === 'POST /api/login') {
      if (req.headers['x-requested-with'] !== 'dash') return json(res, 403, { error: 'forbidden' });
      const now = Date.now();
      const ip = ipOf(req);
      const arr = (fails.get(ip) || []).filter((t) => now - t < 60000);
      fails.set(ip, arr);
      if (fails.size > 500) for (const [k, v] of fails) if (!v.length || now - v[v.length - 1] > 60000) fails.delete(k);
      if (arr.length >= 5) return json(res, 429, { error: 'Terlalu banyak percobaan, tunggu 1 menit' });
      let body;
      try { body = await readBody(req); } catch (e) { return json(res, 400, { error: e.message }); }
      if (!pwOk(body.password)) { arr.push(now); return json(res, 401, { error: 'Password salah' }); }
      const token = createSession({ admin: true });
      res.writeHead(200, headers({
        'Content-Type': 'application/json',
        'Set-Cookie': sessionCookie(token, cfg.dashboard.https),
      }));
      return res.end('{"ok":true}');
    }

    if (!actor) return json(res, 401, { error: 'unauthorized' });

    if (route === 'POST /api/logout') {
      if (req.headers['x-requested-with'] !== 'dash') return json(res, 403, {});
      sessions.delete(cookieOf(req));
      return json(res, 200, { ok: true });
    }

    if (url.pathname.startsWith('/api/member/')) {
      if (!members.settings.enabled) return json(res, 404, { error: 'Tahap 2 belum diaktifkan.' });
      if (route === 'GET /api/member/home') {
        const owned = members.list(actor);
        const home = await serverHome(owned);
        const base = owned.flatMap(bot => bot.baseLog).sort((a,b) => b.ts-a.ts).slice(0,120);
        return json(res, 200, {...home, base});
      }
      if (route === 'GET /api/member/area-map') {
        const instance = manager.get(url.searchParams.get('bot'));
        if (!members.owns(actor, instance)) return json(res,404,{error:'Bot tidak ditemukan.'});
        const live = instance.session?.bot;
        const map = await terrain.wide(live);
        if (!map || instance.session?.bot !== live || !live.entity?.position || live.game.dimension !== map.dimension) return json(res,409,{error:'Peta tersedia saat bot terhubung.'});
        const players = Object.values(live.players || {}).filter(p => p.entity && p.entity !== live.entity)
          .map(p => ({name:p.username,x:p.entity.position.x,z:p.entity.position.z,skin:profileSkin(p)}));
        return json(res,200,{terrain:map, center:live.entity.position, yaw:live.entity.yaw, players, botName:live.username, botSkin:profileSkin(live.players?.[live.username])});
      }
      if (route === 'GET /api/member/status') {
        return json(res, 200, {
          menu: actor.admin ? 'admin' : actor.menu,
          maxBots: members.settings.maxBots,
          maxPerMember: members.settings.maxPerMember,
          profile: actor.admin ? undefined : { id: actor.id, premium: !!members.account(actor.id)?.premium },
          accounts: actor.admin ? members.settings.accounts.map(({ id, enabled, premium }) => ({ id, enabled, premium })) : undefined,
          bots: members.list(actor).map((bot) => {
            const { username, ...status } = bot.status();
            let panel;
            if (!actor.admin && url.searchParams.get('view') === 'bots') {
              const live = bot.session?.bot;
              const skin = live?.username || (bot.cfg.auth === 'offline' ? username : '');
              panel = {
                skin: /^[A-Za-z0-9_]{1,16}$/.test(skin) ? skin : null,
                skinTexture: profileSkin(live?.players?.[skin]),
                armor: [5, 6, 7, 8].map((slot) => {
                  const item = live?.inventory?.slots[slot];
                  const info = itemInfo(item);
                  if (!info) return null;
                  const icon = itemIcon(live.version, info.name);
                  return { name: info.label, icon: bot.session.customIcon?.(info) || (icon && LIVE + icon), ench: info.ench };
                }),
                mapReady: Boolean(live?.entity?.position),
              };
            }
            const deviceCode = bot.session?.deviceCode;
            return { ...status, panel, auth: bot.cfg.auth, owner: actor.admin ? bot.cfg.owner : undefined,
              username: bot.cfg.auth !== 'disabled' ? username : undefined,
              deviceCode: deviceCode?.expires > Date.now() ? deviceCode : undefined };

          }),
        });
      }
      if (route === 'GET /api/member/chat') {
        const bot = manager.get(url.searchParams.get('bot'));
        if (!members.owns(actor, bot)) return json(res, 404, { error: 'Bot tidak ditemukan.' });
        return json(res, 200, { messages: bot.chatBuf.slice(-80) });
      }
      if (route === 'GET /api/member/bot') {
        const name = url.searchParams.get('name');
        const bot = manager.get(name);
        if (!members.owns(actor, bot)) return json(res, 404, { error: 'Bot tidak ditemukan.' });
        const events = await store.queryLogs({ bot: name, limit: 50 });
        if (!sessionFor(cookieOf(req))) return json(res, 401, {});
        const players = (bot.getPlayers()?.list || []).map(({ name, dist }) => ({ name, dist }));
        return json(res, 200, { players, events });
      }
      if (req.method !== 'POST' || req.headers['x-requested-with'] !== 'dash') return json(res, 403, {});
      const b = await readBody(req).catch(() => null);
      if (!b || !sessionFor(cookieOf(req))) return json(res, 400, { error: 'Permintaan tidak valid.' });
      try {
        if (route === 'POST /api/member/add') {
          const bot = members.add(actor, b);
          return json(res, 201, { name: bot.name });
        }
        if (route === 'POST /api/member/delete') {
          const bot = manager.get(b.name);
          if (!members.owns(actor, bot)) return json(res, 404, { error: 'Bot tidak ditemukan.' });
          manager.removeBot(bot);
          return json(res, 200, { ok: true });
        }
        if (route === 'POST /api/member/chat') {
          const bot = manager.get(b.bot);
          if (!members.owns(actor, bot)) return json(res, 404, { error: 'Bot tidak ditemukan.' });
          const message = typeof b.text === 'string' ? b.text.replace(/[\r\n]+/g, ' ').trim() : '';
          if (!message || message.length > 250) {
            return json(res, 400, { error: 'Masukkan pesan atau command, maksimal 250 karakter.' });
          }
          const result = bot.sendChat(message);
          return json(res, result.ok ? 200 : 400, result);
        }
        if (route === 'POST /api/member/control') {
          const { state } = members.control(actor, b.name, b.action);
          return json(res, 200, { state });
        }
        if (route === 'POST /api/member/account' && actor.admin) return json(res, 200, members.updateAccount(b));
        if (route === 'POST /api/member/reset-password' && actor.admin) {
          members.resetBotPassword(actor, manager.get(b.name), b.password);
          return json(res, 200, { ok: true });
        }
      } catch (e) { return json(res, 400, { error: e.message }); }
      return json(res, 403, { error: 'Akses ditolak.' });
    }
    if (!actor.admin) return json(res, 403, { error: 'Akses admin diperlukan.' });

    if (route === 'GET /api/stream') {
      req.socket.setTimeout(0);
      res.writeHead(200, headers({ 'Content-Type': 'text/event-stream', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' }));
      res.write('retry: 3000\n\n');
      clients.set(res, cookieOf(req));
      hub.clients = clients.size;
      sendTo(res, 'init', snapshot());
      req.on('close', () => { clients.delete(res); hub.clients = clients.size; });
      return;
    }
    if (route === 'GET /api/players') return json(res, 200, { players: hist.list() });
    if (route === 'GET /api/player') {
      const d = hist.detail(url.searchParams.get('name') || '');
      return d ? json(res, 200, d) : json(res, 404, { error: 'pemain tidak ditemukan' });
    }
    if (route === 'GET /api/players.csv') {
      res.writeHead(200, headers({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="riwayat-pemain.csv"' }));
      return res.end('\ufeff' + hist.exportCsv());
    }
    if (route === 'GET /api/logs') {
      const q = Object.fromEntries(url.searchParams);
      const events = await store.queryLogs({ date: q.date, type: q.type, bot: q.bot, q: q.q, limit: q.limit });
      return json(res, 200, { events, days: store.listDays() });
    }

    if (req.method === 'POST') {
      if (req.headers['x-requested-with'] !== 'dash') return json(res, 403, { error: 'forbidden' });
      let b;
      try { b = await readBody(req); } catch (e) { return json(res, 400, { error: e.message }); }

      if (url.pathname === '/api/chat') {
        const inst = manager.get(b.bot);
        if (!inst) return json(res, 404, { error: 'bot tidak ada' });
        const r = inst.sendChat(b.text);
        return json(res, r.ok ? 200 : 400, r);
      }
      if (url.pathname === '/api/player') {
        const name = String(b.name || '').trim();
        if (!store.NAME_RE.test(name) || b.action !== 'watch') return json(res, 400, { error: 'permintaan tidak valid' });
        hist.setWatch(name, !!b.on, b.note);
        return json(res, 200, { ok: true });
      }
      if (url.pathname === '/api/whitelist') {
        const name = String(b.name || '').trim();
        const ok = b.action === 'add' ? store.addWhitelist(name) : b.action === 'remove' ? store.removeWhitelist(name) : false;
        if (!ok) return json(res, 400, { error: 'nama tidak valid / tidak ditemukan' });
        hub.emit('wl', store.listWhitelist());
        return json(res, 200, { ok: true });
      }
      if (url.pathname === '/api/bot') {
        const inst = manager.get(b.bot);
        if (!inst) return json(res, 404, { error: 'bot tidak ada' });
        switch (b.action) {
          case 'start': inst.attempts = 0; inst.start(0); break;
          case 'stop': inst.stop(); break;
          case 'restart': inst.restart(); break;
          case 'fishing': inst.setFishing(!!b.on); break;
          case 'config': inst.updateConfig({ mode: b.mode, viewDistance: b.viewDistance }); break;
          default: return json(res, 400, { error: 'aksi tidak dikenal' });
        }
        return json(res, 200, { ok: true, status: inst.status() });
      }
      if (url.pathname === '/api/notify-test') {
        const sent = notify.push('✅ Tes notifikasi dari dashboard BotMC', 'test' + Date.now());
        return json(res, sent ? 200 : 400, { ok: sent, error: sent ? undefined : 'Discord/Telegram belum diatur di config.json' });
      }
    }
    json(res, 404, { error: 'not found' });
  }

  function listen(port, host, publicOnly) {
    const server = http.createServer((req, res) => {
      handle(req, res, publicOnly).catch((e) => {
        console.error('[web] error:', e.message);
        if (!res.headersSent) json(res, 500, { error: 'server error' });
        else res.end();
      });
    });
    viewer.attach(server, (req) => {
      if (!publicOnly && (!privateRequest(req) || (allow.length && !allow.includes(ipOf(req))))) return null;
      const actor = sessionFor(cookieOf(req));
      return publicOnly && actor?.admin ? null : actor;
    }, (req) => {
      const origin = publicOnly ? publicOrigin : (cfg.dashboard.https ? 'https://' : 'http://') + req.headers.host;
      return !req.headers.origin || req.headers.origin === origin;
    });
    server.requestTimeout = 15000;
    server.listen(port, host, () => console.log(`[web] ${publicOnly ? 'Member' : 'Admin'} di http://${host}:${port}`));
    return server;
  }
  const server = listen(cfg.dashboard.port, cfg.dashboard.host, false);
  if (members.settings.enabled && members.settings.publicPort) {
    const memberServer = listen(members.settings.publicPort, '127.0.0.1', true);
    server.once('close', () => memberServer.close());
  }
  return server;
}

module.exports = { startWeb };
