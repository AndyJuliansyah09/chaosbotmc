'use strict';
require('./local-only.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');
const { mkdtempSync, readFileSync, writeFileSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { createServer } = require('node:http');
const protocol = require('minecraft-protocol');
const { openOperations } = require('../src/operations');
const { Manager } = require('../src/manager');
const { createMembers } = require('../src/members');
const { createEly } = require('../src/ely');
const { createObservers } = require('../src/observers');
const { normalizeBot } = require('../src/config');
const { startWeb } = require('../src/web');
const notify = require('../src/notify');
delete process.env.BOTMC_BACKEND_TOKEN;
process.env.BOTMC_MEMBER_KEY = 'a'.repeat(64);
process.env.BOTMC_WAHA_HMAC_KEY = 'a'.repeat(32);
const id = '628333333333@c.us',
  id2 = '628444444444@c.us';
function settings() {
  return {
    dashboard: { host: '127.0.0.1', password: 'fixture', port: 0 },
    members: {
      enabled: true,
      publicUrl: 'https://local.test',
      accounts: [{ id, deathPlayers: ['Steve'] }, { id: id2 }],
      maxBots: 10,
      maxPerMember: 2,
      deathGroup: '12345@g.us',
    },
    server: { host: '127.0.0.1', version: '1.20.1', worlds: { survival: { ids: ['minecraft:overworld'] } } },
    notify: { whatsappUrl: 'http://127.0.0.1:1' },
    limits: { maxViewDistance: 10 },
    bots: [
      normalizeBot(
        { owner: id, ely: true, auth: 'offline', enabled: false, lobby: { enabled: false, steps: [] } },
        'ElyFixture',
      ),
    ],
  };
}
function runtime(t, cfg) {
  const ops = openOperations(':memory:', cfg);
  const store = { setOwn() {}, setDisasterWhitelist() {}, logEvent() {} },
    hub = new EventEmitter();
  const saveConfig = () => ops.transaction(ops.persistMembers);
  const manager = new Manager({ cfg, hub, store, server: cfg.server, limits: cfg.limits, saveConfig });
  const members = createMembers({
    cfg,
    manager,
    ops,
    saveConfig,
    notify: {
      sendWhatsApp() {
        throw Error('WA is disabled');
      },
    },
  });
  manager.observers = manager.env.observers = createObservers(manager, members, ops);
  const ely = (manager.ely = manager.env.ely = createEly({ cfg, manager, members, ops, saveConfig }));
  t.after(() => {
    manager.stopAll();
    ops.db.close();
  });
  return { ops, store, hub, manager, members, ely };
}
function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ely-fixture-'));
  // The caller closes any SQLite handles before cleaning up on Windows.
  return dir;
}
test('migration, backup, ownership, rollback and SQLite restart', (t) => {
  const cfg = settings(),
    dir = scratch(t),
    file = join(dir, 'ops.sqlite'),
    original = join(dir, 'fixture.json');
  writeFileSync(original, JSON.stringify(cfg));
  const db = openOperations(file, cfg, original);
  assert.equal(readFileSync(file + '.pre-migration.json', 'utf8'), readFileSync(original, 'utf8'));
  cfg.members.accounts[0].onlinePlayers = ['Alex'];
  db.transaction(db.persistMembers);
  cfg.members.accounts[1].aliases = [id];
  assert.throws(() => db.transaction(db.persistMembers), /Alias/);
  db.db.close();
  const restored = settings();
  const second = openOperations(file, restored, original);
  assert.deepEqual(restored.members.accounts[0].onlinePlayers, ['alex']);
  assert.deepEqual(restored.members.accounts[0].deathPlayers, ['steve']);
  assert.equal(second.get('SELECT count(*) n FROM identities').n, 2);
  second.db.close();
  rmSync(dir, { force: true, recursive: true });
});
test('local protocol login, view distance 6, system death, end and reconnect with checkpoint', async (t) => {
  const cfg = settings(),
    version = cfg.server.version;
  const server = protocol.createServer({ version, host: '127.0.0.1', port: 0, 'online-mode': false });
  t.after(() => server.close());
  if (!server.socketServer.listening) await once(server, 'listening');
  cfg.server.port = server.socketServer.address().port;
  const data = require('minecraft-data')(version);
  let joins = 0,
    client,
    distance;
  server.on('playerJoin', (c) => {
    client = c;
    joins++;
    c.on('settings', (p) => {
      distance = p.viewDistance;
    });
    c.write('login', {
      ...data.loginPacket,
      entityId: c.id,
      gameMode: 0,
      previousGameMode: -1,
      maxPlayers: 4,
      viewDistance: 6,
      simulationDistance: 6,
      worldName: 'minecraft:overworld',
    });
    c.write('position', { x: 0, y: 700, z: 0, yaw: 0, pitch: 0, flags: 0, teleportId: 1 });
    c.write('update_health', { health: 20, food: 20, foodSaturation: 5 });
  });
  const { manager, ely, ops } = runtime(t, cfg),
    i = manager.list[0];
  async function until(predicate) {
    for (let count = 0; count < 150; count++) {
      if (predicate()) return;
      await sleep(40);
    }
    throw Error('fixture timeout ' + String(predicate) + ' current=' + i.state + ' error=' + i.lastError);
  }
  ely.command({ id }, 'start');
  await until(() => i.session?.booted && distance);
  assert.equal(distance, 6);
  assert.equal(i.session.worldName, 'survival');
  assert.equal(i.session.bot.entity.position.y, 700);
  assert.equal(i.session.fishingEnabled, false);
  client.write('system_chat', {
    content: JSON.stringify({ translate: 'death.attack.fall', with: [{ text: 'Steve' }] }),
    isActionBar: false,
  });
  await until(() => ops.get('SELECT count(*) n FROM outbox').n === 1);
  const area = ely.area('survival');
  area.scan({ entity: { position: { x: 0, z: 0 } }, world: { getColumn: () => true } }, 6, 0);
  client.end('local restart');
  await until(() => i.state === 'reconnecting');
  assert.equal(ops.get('SELECT n FROM coverage WHERE area=?', area.key).n, 169);
  clearTimeout(i.reconnectTimer);
  i.connect();
  await until(() => joins === 2 && i.session?.booted);
  assert.equal(ely.unit(i).mode, 'run');
  assert.equal(i.session.worldName, 'survival');
  ely.command({ id }, 'stop');
  assert.equal(ely.resumeOnBoot(i), false);
});
test('member utility API enforces private membership, prevents cross-account conversion and exposes no guest radar', async (t) => {
  const dir = scratch(t),
    cfg = settings(),
    ctx = runtime(t, cfg);
  ctx.members.redeem = (token) => ({ id: token, revision: 0, menu: 'alt' });
  const server = startWeb({ ...ctx, cfg, macroFile: join(dir, 'macro.sqlite') });
  await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { force: true, recursive: true });
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  async function call(path, body, cookie = '') {
    return fetch(origin + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { cookie, 'x-requested-with': 'dash', 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
  }
  const route = 'member/utility';
  assert.equal((await call(route)).status, 401);
  const login = async (token) =>
    (await call('member-login', { token })).headers.get('set-cookie').split(';')[0];
  const a = await login(id),
    b = await login(id2);
  assert.equal((await call(route, { action: 'enroll', name: 'ElyFixture', on: false }, b)).status, 400);
  assert.equal(
    (await call(route, { action: 'subscribe', player: 'Steve', on: true, id: id2 }, a)).status,
    200,
  );
  assert.equal((await (await call(route, null, b)).json()).panel.selected.length, 0);
  assert.equal((await call(route, { action: 'command', command: 'target Alex' }, b)).status, 200);
  const payload = await (await call(route + '?map', null, a)).json();
  assert.equal(payload.ely.targets[0].mine, false);
  assert.equal(payload.ely.worlds.survival.grid.length, 4096);
  assert.equal((await call('member/home-map?bot=ElyFixture', null, b)).status, 404);
  assert.equal((await call(route, { action: 'enroll', name: 'ElyFixture', on: false }, a)).status, 200);
  assert.equal((await call(route, { action: 'enroll', name: 'ElyFixture', on: true }, a)).status, 200);
});
test('loopback HTTP stub rejects image then receives text only; no external WAHA', async (t) => {
  const received = [];
  const mock = createServer((req, res) => {
    let data = '';
    req.on('data', (chunk) => (data += chunk));
    req.on('end', () => {
      received.push([req.url, JSON.parse(data)]);
      res.writeHead(req.url.endsWith('Image') ? 415 : 200);
      res.end('{"id":"fixture-id"}');
    });
  }).listen(0, '127.0.0.1');
  await once(mock, 'listening');
  t.after(() => mock.close());
  const cfg = settings(),
    { ops } = runtime(t, cfg);
  notify.init({ whatsappUrl: 'http://127.0.0.1:' + mock.address().port }, cfg.members);
  ops.queue('image', cfg.members.deathGroup, 'pos', { file: { data: 'test' } });
  await ops.flush(notify.sendWhatsApp);
  assert.deepEqual(
    received.map((r) => r[0]),
    ['/api/sendImage', '/api/sendText'],
  );
  assert.equal(received[1][1].text, 'pos');
  assert.equal(ops.get('SELECT remote FROM outbox').remote, 'fixture-id');
});
