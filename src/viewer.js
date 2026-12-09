'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { pipeline } = require('node:stream');
const { createGzip } = require('node:zlib');
const { Server } = require('socket.io');
const { attachControls } = require('./viewer-controls');
const { WorldView } = require('prismarine-viewer/viewer/lib/worldView');

const LIVE = '/viewer/live/';
const assetRoot = path.join(path.dirname(require.resolve('prismarine-viewer')), 'public');

// The pinned upstream browser bundle owns rendering, models, entities and camera.
const bundle = fs.readFileSync(path.join(assetRoot, 'index.js'), 'utf8');
const upstreamSocket = 'path:window.location.pathname+"socket.io"';
const upstreamLoop = '!function t(){window.requestAnimationFrame(t),h&&h.update(),u.update(),l.render(u.scene,u.camera)}()';
const hudAnchor = 'let s=!0;const l=new THREE.WebGLRenderer;';
if (![upstreamSocket, upstreamLoop, hudAnchor].every(anchor => bundle.includes(anchor))) {
  throw new Error('Prismarine Viewer berubah. Periksa adaptasi browser BotMC.');
}
const browser = bundle
  .replace(upstreamSocket, upstreamSocket + ',query:{bot:new URLSearchParams(location.search).get("bot")},reconnection:false')
  .replace(upstreamLoop, 'let nextFrame=0;!function t(now=0){window.requestAnimationFrame(t);if(now+0.8<nextFrame)return;nextFrame=Math.max(nextFrame+1000/30,now);h&&h.update();u.update();l.render(u.scene,u.camera)}()')
  .replace(hudAnchor, 'window.attachBotHud(o);o.on("connect_error",()=>document.querySelector("#viewer-status").textContent="Viewer tidak tersedia. Kembali atau muat ulang.");o.on("disconnect",()=>document.querySelector("#viewer-status").textContent="Siaran terputus. Muat ulang untuk menyambung.");o.once("loadChunk",()=>document.querySelector("#viewer-status").textContent="");let s=!0;const l=new THREE.WebGLRenderer;')
  .replace('l.setPixelRatio(window.devicePixelRatio||1)', 'l.setPixelRatio(Math.min(window.devicePixelRatio||1,1.5))');

const icons = new Map();
function itemIcon(version, name) {
  const key = version + '/' + name;
  if (!icons.has(key)) {
    const asset = ['items', 'blocks']
      .map(folder => 'textures/' + version + '/' + folder + '/' + name + '.png')
      .find(file => fs.existsSync(path.join(assetRoot, file)));
    icons.set(key, asset || null);
  }
  return icons.get(key);
}

const ready = (inst) => !!inst?.session?.bot?.entity && inst.session.booted && !inst.session.dead;
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, ch => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
));

function createViewer({ manager, members }) {
  let active;
  const allowed = (actor, inst) => !!actor && !!inst && (actor.admin || members.owns(actor, inst));

  function page(actor, name) {
    const back = actor.admin ? '/' : '/member?view=bots';
    const bots = manager.list.filter((inst) => allowed(actor, inst)).map((inst) => {
      const label = escapeHtml(inst.name);
      return '<li>' + (ready(inst)
        ? '<a href="' + LIVE + '?bot=' + encodeURIComponent(inst.name) + '">' + label + '</a>'
        : label + ' <small>· Bot belum online</small>') + '</li>';
    });
    const inst = manager.get(name);
    const live = allowed(actor, inst) && ready(inst);
    const content = live
      ? '<header class="viewer-top"><a href="/viewer">‹ Pilih bot</a><strong>' + escapeHtml(inst.name) + '</strong><span id="viewer-status" role="status">Memuat dunia…</span>' +
        '<button id="control-toggle" type="button" disabled>Ambil kontrol</button></header>' +
        '<div id="control-look" aria-hidden="true"></div><div id="control-crosshair" aria-hidden="true"></div>' +
        '<div id="control-stick" aria-hidden="true"><span></span></div>' +
        '<div class="touch-actions" aria-label="Kontrol sentuh">' +
        '<button type="button" data-hud-action="Space">Lompat</button><button type="button" data-hud-action="ShiftLeft">Jongkok</button>' +
        '<button type="button" data-hud-action="ControlLeft">Sprint</button><button type="button" data-hud-action="use">Pakai</button>' +
        '<button type="button" data-hud-action="primary">Serang</button></div>' +
        '<section class="viewer-hud" aria-label="Inventori cepat"><div class="hud-readouts">' +
        '<span id="control-health"></span><span id="control-item"></span><span id="control-food"></span></div>' +
        '<div id="control-hotbar" role="group" aria-label="Sembilan slot hotbar"></div></section>' +
        '<script src="viewer-hud.js" defer></script><script src="index.js" defer></script>'
      : '<main><a href="' + back + '">‹ Dashboard</a><h1>Prismarine Viewer</h1><p>Lihat dunia dari sudut pandang bot.</p>' +
        (bots.length ? '<ul>' + bots.join('') + '</ul>' : '<p>Belum ada bot.</p>') + '</main>';

    return '<!doctype html><html lang="id"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<title>Prismarine Viewer · BotMC</title><style>' +
      'body{margin:0;background:#101725;color:#eff5ff;font:16px system-ui}canvas{position:fixed;inset:0;display:block}' +
      'header{position:fixed;z-index:1;top:1rem;left:1rem;right:1rem;display:flex;gap:1rem;align-items:center;flex-wrap:wrap;pointer-events:none}' +
      'header>*{padding:.58rem .85rem;border-radius:.65rem;background:#101725e8}header a{pointer-events:auto}#viewer-status:empty{display:none}' +
      'main{max-width:34rem;margin:10vh auto;padding:1.5rem}a{color:#bcd9ff}ul{padding-left:1.2rem}li{padding:.55rem 0}' +
      '</style>' + (live ? '<link rel="stylesheet" href="viewer-hud.css">' : '') + '<body>' + content + '</body></html>';
  }

  function serveAsset(req, res, name, headers) {
    const type = name.endsWith('.js') ? 'text/javascript; charset=utf-8'
      : name.endsWith('.json') ? 'application/json' : 'image/png';
    if (name === 'viewer-hud.js' || name === 'viewer-hud.css') {
      res.writeHead(200, headers({ 'Content-Type': name.endsWith('.css') ? 'text/css; charset=utf-8' : type }));
      return res.end(fs.readFileSync(path.join(__dirname, '../public', name)));
    }
    if (name === 'index.js') {
      res.writeHead(200, headers({ 'Content-Type': type }));
      return res.end(browser);
    }
    if (name !== 'worker.js' && !/^blocksStates\/\d+(?:\.\d+){1,2}\.json$/.test(name) &&
        !/^textures\/(?:\d+(?:\.\d+){1,2}\.png|\d+(?:\.\d+){1,2}\/(?:[\w-]+\/)*[\w.-]+\.png)$/.test(name)) {
      res.writeHead(404, headers());
      return res.end();
    }
    const responseHeaders = { 'Content-Type': type, 'Cache-Control': 'private, max-age=3600' };
    // The bundled worker compiles Minecraft protocol schemas with Function.
    if (name === 'worker.js') {
      responseHeaders['Content-Security-Policy'] = "default-src 'none'; script-src 'unsafe-eval'";
    }
    const compressible = name === 'worker.js' || name.endsWith('.json');
    const gzip = compressible && /(?:^|,)\s*gzip\s*(?:,|$)/i.test(req.headers['accept-encoding'] || '');
    if (compressible) responseHeaders.Vary = 'Accept-Encoding';
    if (gzip) responseHeaders['Content-Encoding'] = 'gzip';

    const file = fs.createReadStream(path.join(assetRoot, name));
    file.once('open', () => {
      res.writeHead(200, headers(responseHeaders));
      if (gzip) pipeline(file, createGzip({ level: 3 }), res, () => {});
      else pipeline(file, res, () => {});
    });
    res.once('close', () => file.destroy());
    file.on('error', () => {
      if (!res.headersSent && !res.destroyed) {
        res.writeHead(404, headers());
        res.end();
      }
    });
  }

  function attach(server, actorOf, validOrigin) {
    const io = new Server(server, {
      path: LIVE + 'socket.io', serveClient: false, maxHttpBufferSize: 4096,
      allowRequest: (req, callback) => callback(null, !!actorOf(req) && validOrigin(req)),
    });
    io.use((socket, next) => {
      const name = socket.handshake.query.bot;
      const inst = typeof name === 'string' && manager.get(name);
      if (!allowed(actorOf(socket.request), inst) || !ready(inst)) return next(new Error('Viewer tidak tersedia.'));
      socket.data.inst = inst;
      next();
    });
    io.on('connection', (socket) => {
      if (active) {
        socket.disconnect(true);
        return;
      }
      const inst = socket.data.inst;
      if (!allowed(actorOf(socket.request), inst) || !ready(inst)) return socket.disconnect(true);
      active = socket;
      const session = inst.session;
      const bot = session.bot;
      // WorldView streams only. Manual inputs use separate validated events.
      const emitter = { on() {}, emit: (event, data) => {
        if (socket.connected) socket.emit(event, data);
      } };
      const view = new WorldView(bot.world, 3, bot.entity.position, emitter);
      const close = () => socket.disconnect(true);
      const valid = () => inst.session === session && ready(inst) && allowed(actorOf(socket.request), inst);
      const onMove = () => {
        if (!valid()) return close();
        const { position, yaw, pitch } = bot.entity;
        socket.volatile.emit('position', { pos: position, yaw, pitch });
        view.updatePosition(position).catch(close);
      };
      const timer = setInterval(() => { if (!valid()) close(); }, 1000);
      timer.unref();
      socket.once('disconnect', () => {
        clearInterval(timer);
        bot.removeListener('move', onMove);
        bot.removeListener('end', close);
        bot.removeListener('respawn', close);
        bot.removeListener('death', close);
        view.removeListenersFromBot(bot);
        if (active === socket) active = null;
      });
      socket.emit('version', bot.version);
      attachControls(socket, session, valid, itemIcon);
      socket.emit('position', { pos: bot.entity.position, yaw: bot.entity.yaw, pitch: bot.entity.pitch });
      view.listenToBot(bot);
      bot.on('move', onMove);
      bot.once('end', close);
      bot.once('respawn', close);
      bot.once('death', close);
      view.init(bot.entity.position).catch(close);
    });
  }

  return { page, serveAsset, attach };
}

module.exports = { createViewer, LIVE };
