'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { pipeline } = require('node:stream');
const { createGzip } = require('node:zlib');
const { Server } = require('socket.io');
const { attachControls } = require('./viewer-controls');
const { attachChests } = require('./viewer-chests');
const { attachAppearance } = require('./viewer-appearance');
const { profileSkin } = require('./skins');
const { WorldView } = require('prismarine-viewer/viewer/lib/worldView');
const { getVersion } = require('prismarine-viewer/viewer/lib/version');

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
const nameTag = 'if(void 0!==t.username){const e=s(500,100),r=e.getContext("2d");r.font="50pt Arial",r.fillStyle="#000000",r.textAlign="left",r.textBaseline="top";const a=t.username;r.fillText(a,100,0);const o=new n.Texture(e);o.needsUpdate=!0;const l=new n.SpriteMaterial({map:o}),u=new n.Sprite(l);u.position.y+=t.height+.6,i.mesh.add(u)}';
const playerMesh = 'const i=new a("1.16.4",t.name,e);';
const worldAnchor = 'const u=new r(l);';
if (![nameTag, playerMesh, worldAnchor].every(anchor => bundle.includes(anchor))) {
  throw new Error('Adaptasi pemain atau chest Prismarine Viewer perlu diperbarui.');
}
const browser = bundle
  .replace(nameTag, 'if(t.username)window.decorateViewerPlayer(n,i.mesh,t);')
  .replace('function(t,e){if(t.name)try{', 'function(t,e){if(t.name==="item_display")return new n.Group;if(t.name)try{')
  .replace('const e=this.entities[t.id];if(t.delete', 'const e=this.entities[t.id];if(t.username&&!t.delete)window.decorateViewerPlayer(n,e,t);if(t.delete')
  .replace('t.delete&&(this.scene.remove(e),', 't.delete&&(window.disposeViewerSkin(e),this.scene.remove(e),')
  .replace(').start(),t.yaw){', ').start(),Number.isFinite(t.yaw)){')
  .replace(worldAnchor, worldAnchor + 'window.attachViewerChests(THREE,o,u);window.attachViewerModels(THREE,o,u);const updateCamera=window.attachViewerCamera(THREE,o,u);')
  .replace(upstreamSocket, upstreamSocket + ',query:{bot:new URLSearchParams(location.search).get("bot")},reconnection:false')
  .replace(upstreamLoop, 'let nextFrame=0;!function t(now=0){window.requestAnimationFrame(t);const aim=o.viewerAim();if(!aim&&now+0.8<nextFrame)return;nextFrame=now+1000/30;h&&h.update();u.update();updateCamera(now,aim);l.render(u.scene,u.camera)}()')
  .replace(hudAnchor, 'window.attachBotHud(o);o.on("connect_error",()=>document.querySelector("#viewer-status").textContent="Viewer tidak tersedia. Kembali atau muat ulang.");o.on("disconnect",()=>document.querySelector("#viewer-status").textContent="Siaran terputus. Muat ulang untuk menyambung.");o.once("loadChunk",()=>document.querySelector("#viewer-status").textContent="");let s=!0;const l=new THREE.WebGLRenderer;')
  .replace('l.setPixelRatio(window.devicePixelRatio||1)', 'l.setPixelRatio(Math.min(window.devicePixelRatio||1,1.5))');

const icons = new Map();
function itemIcon(version, name) {
  version = getVersion(version);
  if (!version) return null;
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
    const memberHome = '/member?view=bots';
    const back = actor.admin ? '/' : escapeHtml((members.settings.backendUrl ? new URL(members.settings.publicUrl).origin : '') + memberHome);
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
        '<button id="viewer-chat-toggle" type="button">Chat (T)</button><button id="control-toggle" type="button" disabled>Ambil kontrol</button></header>' +
        '<div id="control-look" aria-hidden="true"></div><div id="control-crosshair" aria-hidden="true"></div>' +
        '<div id="control-stick" aria-hidden="true"><span></span></div>' +
        '<div class="touch-actions" aria-label="Kontrol sentuh">' +
        '<button type="button" data-hud-action="Space">Lompat / Naik</button><button type="button" data-hud-action="ShiftLeft">Jongkok</button>' +
        '<button type="button" data-hud-action="ControlLeft">Sprint</button><button type="button" data-hud-action="use">Pakai</button>' +
        '<button type="button" data-hud-action="primary">Serang</button></div>' +
        '<section class="viewer-hud" aria-label="Inventori cepat"><div class="hud-readouts">' +
        '<span id="control-health"></span><span id="control-item"></span><span id="control-food"></span></div>' +
        '<div id="control-hotbar" role="group" aria-label="Sembilan slot hotbar"></div></section>' +
        '<section class="viewer-chat" aria-label="Chat Minecraft"><div id="viewer-messages" role="log"></div>' +
        '<form id="viewer-chat-form" hidden><input name="text" aria-label="Pesan atau command Minecraft" placeholder="Pesan atau /command" maxlength="250" required><button>Kirim</button></form><small id="viewer-chat-status" role="status"></small></section>' +
        '<dialog id="viewer-container"><h2 id="viewer-container-title"></h2><div id="viewer-container-slots"></div>' +
        '<p id="viewer-container-status" role="status"></p><button id="viewer-container-close" type="button">Tutup</button></dialog>' +
        '<script src="/assets/minecraft-chat.js?v=3" defer></script><script src="viewer-panels.js" defer></script><script src="viewer-world.js" defer></script><script src="viewer-models.js" defer></script><script src="viewer-hud.js" defer></script><script src="index.js" defer></script>'
      : '<main><a href="' + back + '">‹ Dashboard</a><h1>Prismarine Viewer</h1><p>Lihat dunia dari sudut pandang bot.</p>' +
        (bots.length ? '<ul>' + bots.join('') + '</ul>' : '<p>Belum ada bot.</p>') + '</main>';

    return '<!doctype html><html lang="id"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<title>Prismarine Viewer · BotMC</title><link rel="icon" href="/assets/gokil-icon.png"><style>' +
      'body{margin:0;background:#101725;color:#eff5ff;font:16px system-ui}canvas{position:fixed;inset:0;display:block}' +
      'header{position:fixed;z-index:1;top:1rem;left:1rem;right:1rem;display:flex;gap:1rem;align-items:center;flex-wrap:wrap;pointer-events:none}' +
      'header>*{padding:.58rem .85rem;border-radius:.65rem;background:#101725e8}header a{pointer-events:auto}#viewer-status:empty{display:none}' +
      'main{max-width:34rem;margin:10vh auto;padding:1.5rem}a{color:#bcd9ff}ul{padding-left:1.2rem}li{padding:.55rem 0}' +
      '</style>' + (live ? '<link rel="stylesheet" href="viewer-hud.css">' : '') + '<body>' + content + '</body></html>';
  }

  function serveAsset(req, res, name, headers) {
    const type = name.endsWith('.js') ? 'text/javascript; charset=utf-8'
      : name.endsWith('.json') ? 'application/json' : 'image/png';
    if (name === 'viewer-hud.js' || name === 'viewer-panels.js' || name === 'viewer-world.js' || name === 'viewer-models.js' || name === 'viewer-hud.css') {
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
      const chestStream = attachChests(bot, socket);
      const appearance = attachAppearance(session, socket);
      const emitter = { on() {}, emit: (event, data) => {
        if (!socket.connected) return;
        if (event === 'entity' && data.username) {
          const player = bot.players[data.username];
          data.skin = profileSkin(player);
          data.slim = player?.skinData?.model === 'slim';
        }
        socket.emit(event, data);
        if (event === 'entity') {
          if (data.delete) appearance.forget(data.id);
          else if (data.name) appearance.show(bot.entities[data.id]);
        }
        if (event === 'loadChunk') chestStream.load(data);
        if (event === 'unloadChunk') chestStream.unload(data);
        if (event === 'blockUpdate') chestStream.update(data);
      } };
      const playerUpdated = (player) => {
        const entity = player.entity;
        if (entity && entity !== bot.entity) emitter.emit('entity', {
          id: entity.id, name: entity.name, username: player.username, height: entity.height,
          pos: entity.position, yaw: entity.yaw,
        });
      };
      bot.on('playerUpdated', playerUpdated);
      bot.on('playerJoined', playerUpdated);
      const view = new WorldView(bot.world, 3, bot.entity.position, emitter);
      const close = () => socket.disconnect(true);
      const valid = () => inst.session === session && ready(inst) && allowed(actorOf(socket.request), inst);
      const onMove = () => {
        if (!valid()) return close();
        const { position, yaw, pitch, eyeHeight } = bot.entity;
        socket.volatile.emit('position', { pos: position, yaw, pitch, eyeHeight });
        view.updatePosition(position).catch(close);
      };
      const timer = setInterval(() => { if (!valid()) close(); }, 1000);
      timer.unref();
      socket.once('disconnect', () => {
        clearInterval(timer);
        bot.removeListener('move', onMove);
        bot.off('playerUpdated', playerUpdated);
        bot.off('playerJoined', playerUpdated);
        bot.removeListener('end', close);
        bot.removeListener('respawn', close);
        bot.removeListener('death', close);
        view.removeListenersFromBot(bot);
        if (active === socket) active = null;
      });
      socket.emit('version', bot.version);
      attachControls(socket, session, valid, itemIcon);
      socket.on('viewer:chat', (text, ack) => {
        if (!valid() || typeof ack !== 'function') return;
        if (typeof text !== 'string' || !text.trim() || text.length > 250) {
          return ack({ error: 'Masukkan pesan chat yang valid.' });
        }
        ack(inst.sendChat(text));
      });
      let lastMessage;
      const chatTimer = setInterval(() => {
        if (!valid()) return;
        const latest = inst.chatBuf.at(-1);
        if (latest === lastMessage) return;
        lastMessage = latest;
        socket.emit('viewer:messages', inst.chatBuf.slice(-40));
      }, 350);
      chatTimer.unref();
      socket.once('disconnect', () => clearInterval(chatTimer));
      socket.emit('position', { pos: bot.entity.position, yaw: bot.entity.yaw, pitch: bot.entity.pitch, eyeHeight: bot.entity.eyeHeight });
      view.listenToBot(bot);
      bot.on('move', onMove);
      const resync = () => {
        const { position, yaw, pitch, eyeHeight } = bot.entity;
        socket.emit('position', { pos: position, yaw, pitch, eyeHeight, corrected: true });
      };
      bot.on('forcedMove', resync);
      socket.once('disconnect', () => bot.off('forcedMove', resync));
      bot.once('end', close);
      bot.once('respawn', close);
      bot.once('death', close);
      view.init(bot.entity.position).catch(close);
    });
  }

  return { page, serveAsset, attach };
}

module.exports = { createViewer, LIVE, itemIcon };
