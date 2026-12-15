'use strict';
require('./local-only.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Vec3 } = require('vec3');
const { createHmac } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
const { openOperations } = require('../src/operations');
const { createMembers } = require('../src/members');
const { createObservers, bindWorld, parseDeath, observerState } = require('../src/observers');
const { Patrol, bounds } = require('../src/patrol');
const { createEly } = require('../src/ely');
const { acceptTPA } = require('../src/ely-pilot');
const { proxyConnector } = require('../src/ely-proxy');
const flight = require('../src/ely-flight');
const alice = '628111111111@c.us',
  bob = '628222222222@c.us',
  group = '100000@g.us';
process.env.BOTMC_MEMBER_KEY = '1'.repeat(64);
process.env.BOTMC_WAHA_HMAC_KEY = 'test'.repeat(10);
const actor = { id: alice };
function fixture(t) {
  const cfg = {
    server: {
      host: '127.0.0.1',
      port: 25565,
      worlds: { survival: { ids: ['test:a'] }, resource: { ids: ['test:b'] } },
    },
    members: {
      enabled: true,
      publicUrl: 'https://panel.test',
      accounts: [{ id: alice, aliases: ['123@lid'] }, { id: bob }],
      deathGroup: group,
    },
    notify: { whatsappUrl: 'http://127.0.0.1:1' },
    ely: { homeSuccess: 'Home saved', vaultTitle: 'Vault 1' },
  };
  const ops = openOperations(':memory:', cfg);
  t.after(() => ops.db.close());
  const manager = {
    list: [],
    get(name) {
      return this.list.find((i) => i.name === name);
    },
  };
  const replies = [];
  const saveConfig = () => ops.transaction(ops.persistMembers);
  const members = createMembers({
    cfg,
    ops,
    manager,
    saveConfig,
    notify: { sendWhatsApp: async (...params) => replies.push(params) },
  });
  manager.observers = createObservers(manager, members, ops);
  const ely = (manager.ely = createEly({ manager, members, ops, cfg, saveConfig }));
  let seq = 0;
  async function wa(sender, body, extra = {}) {
    const payload = { from: group, fromMe: false, id: String(++seq), participant: sender, body, ...extra };
    const raw = Buffer.from(JSON.stringify({ event: 'message', session: 'default', payload }));
    const sig = createHmac('sha512', process.env.BOTMC_WAHA_HMAC_KEY).update(raw).digest('hex');
    assert.equal(await members.webhook(raw, { 'x-webhook-hmac': sig }), true);
  }
  function add(name = 'Ely1', isEly = true) {
    const wing = { name: 'elytra', maxDurability: 432, durabilityUsed: 6 };
    const rockets = { name: 'firework_rocket', count: 128 };
    const bot = Object.assign(new EventEmitter(), {
      _client: new EventEmitter(),
      players: { Self: {} },
      entities: {},
      registry: { language: {}, blocksByStateId: { 1: { name: 'stone', boundingBox: 'block' } } },
      entity: {
        position: new Vec3(0, 700, 0),
        velocity: new Vec3(0, 0, 1),
        yaw: 0,
        pitch: 0,
        onGround: false,
        elytraFlying: true,
      },
      world: { getColumn: () => ({ getBlockStateId: (v) => (v.y === 63 ? 1 : 0) }) },
      game: { minY: -64, height: 384, dimension: 'overworld' },
      inventory: { slots: { 6: wing }, items: () => [rockets] },
      getEquipmentDestSlot: () => 6,
      heldItem: rockets,
      health: 20,
      look: async () => {},
      clearControlStates() {},
      blockAt: () => ({ boundingBox: 'empty', name: 'air' }),
      setControlState() {},
      commands: [],
      chat(cmd) {
        this.commands.push(cmd);
      },
      activateItem() {
        this.used = true;
      },
    });
    const inst = {
      name,
      server: cfg.server,
      cfg: { name, ely: isEly, owner: alice },
      state: 'survival',
      wantRun: true,
      baseLog: [],
      effectiveViewDistance: () => 6,
      start() {
        throw Error('No connection allowed');
      },
      stop() {
        this.wantRun = false;
      },
    };
    const s = (inst.session = { inst, bot, booted: true, worldName: 'survival', worldEpoch: 1 });
    manager.list.push(inst);
    if (isEly) ely.bind(s);
    return s;
  }
  return { cfg, ops, manager, members, add, wa, replies, ely };
}
test('WA and web off are owner-only, two observers produce one death after tab removal', async (t) => {
  const { ops, add, wa, members, manager, replies } = fixture(t);
  await wa('123@lid', 'b!notify death Kurazim');
  await wa(bob, 'b!notify death Kurazim');
  await wa(bob, 'b!notify death Kurazim off');
  await wa(bob, 'b!notify death Kurazim off', { participantAlt: alice });
  assert.equal(replies.length, 3);
  members.updateDeath({ id: bob }, { player: 'Kurazim', on: false, id: alice });
  assert.deepEqual(members.deathSettings(actor).selected, ['kurazim']);
  assert.equal(ops.all('SELECT * FROM subscriptions').length, 1);
  const bots = [add('a'), add('b')];
  for (const s of bots) s.bot.players.Kurazim = {};
  manager.observers.sample();
  for (const s of bots) {
    delete s.bot.players.Kurazim;
    s.bot.emit('message', { json: { text: '☠ Kurazim fell from a high place' } }, 'system');
  }
  const rows = ops.all('SELECT * FROM outbox');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].chat, group);
  assert.deepEqual(JSON.parse(rows[0].extra).mentions, [alice]);
  assert.equal(parseDeath({ json: { text: '☠ Kurazim died' } }, 'chat'), undefined);
  assert.equal(
    parseDeath({ json: { translate: 'death.attack.fall', with: [{ text: 'Kurazim' }] } }, 'system').name,
    'Kurazim',
  );
});
test('online and offline from tablist, no duplicate or mass logout on observer loss', async (t) => {
  const { wa, ops, manager, add } = fixture(t);
  await wa(alice, 'b!notify player online Kurazim');
  const a = add('a'),
    b = add('b'),
    o = manager.observers;
  o.sample(1000);
  a.bot.players.Kurazim = {};
  b.bot.players.Kurazim = {};
  o.sample(2000);
  assert.equal(o.status('kurazim', 2000), 'online');
  delete a.bot.players.Kurazim;
  o.sample(3000);
  assert.equal(ops.all('SELECT * FROM outbox').length, 1);
  delete b.bot.players.Kurazim;
  o.sample(4000);
  o.sample(18000);
  assert.equal(o.status('Kurazim', 18000), 'unknown');
  o.sample(19001);
  assert.equal(o.status('Kurazim', 19001), 'offline');
  assert.equal(ops.all('SELECT * FROM outbox').length, 2);
  a.dead = b.dead = true;
  o.sample(20000);
  assert.equal(o.status('Kurazim', 20000), 'unknown');
  b.dead = false;
  b.bot.players.Kurazim = {};
  o.sample(22000);
  assert.equal(ops.all('SELECT * FROM outbox').length, 2);
});
test('durable queue retries locally and stores ID, no network', async (t) => {
  const { ops } = fixture(t);
  ops.queue('x', group, 'local', {}, 100, 1000);
  await ops.flush(async () => {
    throw Error('timeout');
  }, 1000);
  assert.equal(ops.get('SELECT due FROM outbox').due, 6000);
  await ops.flush(async () => ({ id: 'mock' }), 6000);
  assert.equal(ops.get('SELECT remote FROM outbox').remote, 'mock');
});
test('home distinguishes offline, login, two worlds, stale and lobby without hostname filter', (t) => {
  const { add, members, manager } = fixture(t),
    hub = new EventEmitter();
  const home = require('../src/gokilcraft')(manager, hub, members, { setDisasterWhitelist() {} });
  assert.equal(home().summary, 'Belum ada bot terdaftar');
  const a = add('a'),
    b = add('b');
  a.booted = false;
  assert.equal(observerState(a.inst), 'login');
  a.booted = true;
  b.worldName = 'resource';
  hub.emit('status');
  assert.equal(home().online, true);
  assert.deepEqual(home().worlds, { survival: 1, resource: 1 });
  a.packetAt = 1;
  b.dead = true;
  hub.emit('status');
  assert.equal(home().stale, true);
  assert.equal(home().online, null);
  a.packetAt = Date.now();
  a.stayInLobby = true;
  assert.equal(observerState(a.inst), 'lobby');
});
test('world is distinguished by confirmed IDs even in same dimension', (t) => {
  const s = fixture(t).add();
  bindWorld(s);
  for (const [id, expected] of [
    ['test:a', 'survival'],
    ['test:b', 'resource'],
    ['test:c', 'unknown'],
  ]) {
    s.bot._client.emit('respawn', { worldState: { worldName: id } });
    assert.equal(s.changingWorld, true);
    s.bot.emit('spawn');
    assert.equal(s.worldName, expected);
  }
});
test('ten non-overlapping assignments, signed coords, gap repair, durable coverage and next cycle', (t) => {
  const { ops, add } = fixture(t),
    area = [-8000, -8000, 7999, 7999];
  assert.equal(bounds(area).total, 1000000);
  const m = new Patrol(ops, 'one', area);
  m.assign(
    Array.from({ length: 10 }, (_, n) => 'b' + n),
    6,
  );
  const ranges = [...m.work.values()];
  assert.equal(ranges.length, 10);
  for (let i = 0; i < 10; i++) {
    assert.equal(ranges[i].right - ranges[i].left + 1, 100);
    if (i > 0) assert.equal(ranges[i].right + 1, ranges[i - 1].left);
  }
  const start = m.waypoint('b0', { x: 0, z: 0 }),
    end = m.waypoint('b0', start),
    next = m.waypoint('b0', end);
  assert.equal(start.x, end.x);
  assert.ok(end.z > start.z);
  assert.equal(next.z, end.z);
  assert.ok(next.x < end.x);
  const b = add().bot;
  b.world.getColumn = (x, z) => !(x === 1 && z === 2);
  m.scan(b, 6);
  m.scan(b, 6);
  m.save();
  assert.equal(m.n, 168);
  const reload = new Patrol(ops, 'one', area);
  assert.equal(reload.n, 168);
  const mini = new Patrol(ops, 'mini', [-32, -32, 47, 47]);
  mini.scan(b, 6);
  assert.equal(mini.n, 24);
  mini.assign(['a'], 6);
  mini.work.get('a').lane = 1;
  assert.deepEqual(mini.waypoint('a', b.entity.position), { x: 24, z: 40 });
  b.world.getColumn = () => true;
  mini.scan(b, 6);
  mini.reset();
  assert.equal(mini.cycle, 2);
  assert.equal(mini.n, 0);
});
test('target at ground while bot at Y=700 triggers orbit and one alert, shared target ownership', (t) => {
  const { ely, add, manager, ops } = fixture(t),
    s = add();
  ely.command(actor, 'target Kurazim');
  ely.command({ id: bob }, 'target Kurazim');
  ely.command({ id: bob }, 'target remove Kurazim');
  ely.command(actor, 'altitude 700');
  ely.command(actor, 'start');
  const e = (s.bot.entities[2] = { type: 'player', username: 'Kurazim', position: new Vec3(10, 64, 8) });
  const now = Date.now();
  s.bot.players.Kurazim = {};
  manager.observers.sample(now);
  ely.tick(now);
  ely.tick(now + 600);
  const u = ely.unit(s.inst);
  assert.equal(u.phase, 'ORBIT');
  assert.equal(u.focus.y, 64);
  e.position.x = 24;
  ely.tick(now + 1200);
  assert.equal(u.focus.x, 24);
  assert.equal(ops.all('SELECT * FROM outbox').length, 1);
  delete s.bot.entities[2];
  ely.tick(now + 1800);
  assert.equal(u.phase, 'PATROL');
  assert.match(ely.command(actor, 'find kurazim'), /24 \/ 64 \/ 8/);
  assert.ok(ely.area('survival').n > 0);
  ely.command(actor, 'stop');
  ely.tick(now + 2000);
  assert.equal(u.phase, 'LANDING');
  assert.equal(ely.resumeOnBoot(s.inst), false);
});
test('TPA air allowlist, fake chat, tpahere, replay and unsafe window', (t) => {
  const s = fixture(t).add(),
    d = { tpa: true, air: true, allow: ['steve'], phase: 'ORBIT' };
  const rules = { tpaRequest: 'TPA {player} here', accept: '/tpaccept {player}', tpaHere: 'Go to {player}' };
  const attempt = (msg, pos = 'system', now = 100000) =>
    acceptTPA(s, d, rules, { json: { text: msg } }, pos, null, now);
  assert.equal(attempt('TPA Steve here', 'chat'), false);
  assert.equal(attempt('TPA Other here'), false);
  assert.equal(attempt('Go to Steve'), false);
  assert.equal(attempt('TPA Steve here'), true);
  assert.equal(attempt('TPA Steve here'), false);
  s.bot.currentWindow = {};
  assert.equal(attempt('TPA Steve here', 'system', 140000), false);
  assert.deepEqual(s.bot.commands, ['/tpaccept Steve']);
});
test('proxy fail closed and no direct socket on failure', async (t) => {
  const s = fixture(t).add();
  assert.throws(() => proxyConnector(s, s.inst.server, 'MISSING_ID'));
  process.env.BOTMC_PROXY_FIXTURE = 'socks5://127.0.0.1:1';
  let stopped = false;
  s.inst.onSessionEnd = () => {
    stopped = true;
  };
  proxyConnector(s, s.inst.server, 'FIXTURE', async () => {
    throw Error('mock');
  })({});
  await sleep(5);
  assert.equal(stopped, true);
});
test('sethome requires exact confirmation and vault fails closed on wrong window, empty or full', async (t) => {
  const s = fixture(t).add(),
    b = s.bot;
  b.entity.onGround = true;
  await assert.rejects(flight.setHome(s, {}), /belum/);
  b.chat = () => {
    b.emit('message', { json: { text: 'Saved' } }, 'chat');
    b.emit('message', { json: { text: 'Saved' } }, 'system');
  };
  assert.equal((await flight.setHome(s, { homeSuccess: 'Saved' })).world, 'survival');
  b.closeWindow = () => (b.currentWindow = null);
  for (const title of ['Wrong', 'Vault 1']) {
    b.chat = () => {
      b.currentWindow = {
        title,
        type: 'minecraft:generic_9x3',
        inventoryStart: 27,
        inventoryEnd: 63,
        slots: Array(63).fill(null),
      };
      b.emit('windowOpen', b.currentWindow);
    };
    await assert.rejects(flight.refill(s, { vaultTitle: 'Vault 1' }), /tidak cocok|kosong/);
  }
  b.inventory.slots[6].durabilityUsed = 430;
  await assert.rejects(flight.equip(s), /cadangan/);
});
test('all offline, verified landing to spawn and resume only on online, manual stop persists', async (t) => {
  const { manager, ely, add } = fixture(t),
    s = add(),
    b = s.bot;
  b.entity.onGround = true;
  b.entity.elytraFlying = false;
  b.entity.position.y = 64;
  const now = Date.now();
  ely.command(actor, 'target Kurazim');
  ely.command(actor, 'start');
  const u = ely.unit(s.inst);
  b.chat = (cmd) => {
    b.commands.push(cmd);
    if (cmd.startsWith('/sethome')) b.emit('message', { json: { text: 'Home saved' } }, 'system');
    else {
      s.worldEpoch++;
      s.worldName = cmd === '/spawn' ? 'spawn' : 'survival';
    }
  };
  manager.observers.sample(now);
  ely.tick(now);
  for (let i = 1; i <= 32; i++) {
    manager.observers.sample(now + i * 1000);
    ely.tick(now + i * 1000);
  }
  await sleep(260);
  assert.equal(u.phase, 'STANDBY', u.reason);
  assert.deepEqual(b.commands, ['/sethome elybot', '/spawn']);
  s.inst.server.globalTab = true;
  b.players.Kurazim = {};
  manager.observers.sample(now + 34000);
  ely.tick(now + 34000);
  await sleep(260);
  assert.equal(b.commands.at(-1), '/home elybot');
  assert.equal(u.phase, 'PREFLIGHT');
  ely.command(actor, 'stop');
  assert.equal(ely.resumeOnBoot(s.inst), false);
});

test('worldState.name and new epoch invalidate stale chunks and entities even with equal dimension', (t) => {
  const { add } = fixture(t),
    s = add();
  bindWorld(s);
  const b = s.bot;
  b._client.emit('login', { worldState: { name: 'test:a' } });
  b.emit('spawn');
  b._client.emit('map_chunk', { x: 1, z: 1 });
  assert.ok(b.elyColumn(1, 1));
  b.entities[14] = { type: 'player', username: 'Test' };
  b._client.emit('respawn', { worldState: { name: 'test:b' } });
  b.emit('spawn');
  assert.equal(s.worldName, 'resource');
  assert.equal(b.elyColumn(1, 1), undefined);
  assert.equal(b.elyFresh(b.entities[14]), false);
  b._client.emit('map_chunk', { x: 1, z: 1 });
  assert.ok(b.elyColumn(1, 1));
  b._client.emit('unload_chunk', { chunkX: 1, chunkZ: 1 });
  assert.equal(b.elyColumn(1, 1), undefined);
});
test('group change cancels queued deliveries, custom deaths only match the verified template', async (t) => {
  const { ops, cfg } = fixture(t);
  ops.queue('death:test', group, 'fixture');
  cfg.members.deathGroup = '200000@g.us';
  let called = false;
  await ops.flush(async () => {
    called = true;
  });
  assert.equal(called, false);
  assert.equal(ops.get('SELECT state FROM outbox').state, 'cancelled');
  const template = ['[GC] {player} has fallen'];
  const message = { json: { text: '[GC] Alex has fallen' } };
  assert.equal(parseDeath(message, 'system', {}, null, template).name, 'Alex');
  assert.equal(parseDeath(message, 'system', {}, 'signed-player', template), undefined);
});
test('manual stop persists across reconnect even when target is present', async (t) => {
  const { add, ely, manager } = fixture(t),
    s = add(),
    now = Date.now();
  s.bot.players.Kurazim = {};
  manager.observers.sample(now);
  ely.command(actor, 'target Kurazim');
  ely.command(actor, 'start');
  ely.tick(now);
  ely.command(actor, 'stop');
  s.bot.entity.onGround = true;
  s.bot.entity.elytraFlying = false;
  ely.tick(now + 200);
  ely.tick(now + 1000);
  await sleep(1);
  assert.equal(ely.unit(s.inst).phase, 'IDLE');
  ely.detach(s);
  ely.bind(s);
  ely.tick(now + 3000);
  ely.tick(now + 4000);
  await sleep(1);
  assert.equal(ely.unit(s.inst).phase, 'IDLE');
  assert.equal(ely.resumeOnBoot(s.inst), false);
});
test('verification failure retains landing point and never sends spawn or vault commands', async (t) => {
  const { add, ely, manager, cfg, ops } = fixture(t),
    s = add(),
    now = Date.now();
  s.bot.entity.onGround = true;
  s.bot.entity.elytraFlying = false;
  delete cfg.ely.homeSuccess;
  ely.command(actor, 'standby');
  manager.observers.sample(now);
  ely.tick(now);
  ely.tick(now + 1000);
  await sleep(1);
  assert.equal(ely.unit(s.inst).phase, 'SAFE_STOP');
  assert.deepEqual(s.bot.commands, []);
  assert.equal(ops.get('SELECT count(*) n FROM outbox').n, 1);
});
test('selective vault withdrawal, equipment verified and high-altitude durability reserve', async (t) => {
  const { add } = fixture(t),
    s = add(),
    b = s.bot;
  assert.ok(flight.reserve(b, 700) > 50);
  b.entity.onGround = true;
  b.entity.elytraFlying = false;
  const slots = Array(63).fill(null),
    clicks = [];
  slots[0] = { name: 'diamond', count: 10 };
  slots[3] = { name: 'firework_rocket', count: 64 };
  slots[7] = { name: 'firework_rocket', count: 8 };
  b.chat = () => {
    b.currentWindow = {
      title: 'PV',
      type: 'minecraft:generic_9x3',
      inventoryStart: 27,
      inventoryEnd: 63,
      slots,
    };
    b.emit('windowOpen', b.currentWindow);
  };
  b.clickWindow = async (index) => {
    clicks.push(index);
    slots[index + 27] = slots[index];
    slots[index] = null;
  };
  b.closeWindow = () => {
    b.currentWindow = null;
    b.inventory.items = () => slots.slice(27).filter(Boolean);
  };
  await flight.refill(s, { vaultTitle: 'PV' });
  assert.deepEqual(clicks, [3, 7]);
  assert.equal(slots[0].count, 10);
  assert.equal(flight.supplies(b).rockets, 72);
  b.inventory.slots[6].durabilityUsed = 422;
  slots[28] = { name: 'elytra', maxDurability: 432, durabilityUsed: 1 };
  b.equip = async () => {};
  await assert.rejects(flight.equip(s), /Pemasangan/);
  b.equip = async (item) => {
    b.inventory.slots[6] = item;
  };
  await flight.equip(s);
  assert.ok(flight.supplies(b).wings > 90);
});
test('ten simulated workers share coverage; disconnect redistributes strips without double-counting', (t) => {
  const { add, ely, manager } = fixture(t),
    now = Date.now();
  const bots = Array.from({ length: 10 }, (_, i) => add('Worker' + i));
  ely.command(actor, 'auto off');
  ely.command(actor, 'altitude 700');
  ely.command(actor, 'start');
  manager.observers.sample(now);
  ely.tick(now);
  ely.tick(now + 700);
  const m = ely.area('survival');
  assert.equal(m.work.size, 10);
  assert.equal(m.n, 169);
  bots[3].dead = true;
  ely.tick(now + 1100);
  assert.equal(m.work.size, 9);
  assert.equal(m.work.has('Worker3'), false);
  bots[3].dead = false;
  ely.tick(now + 2200);
  assert.equal(m.work.size, 10);
  ely.command(actor, 'world both');
  ely.tick(now + 3400);
  assert.equal(bots.filter((s) => ely.unit(s.inst).world === 'resource').length, 5);
});
test('editing a verified alias is unique and queued mentions are checked again after opt-out', async (t) => {
  const { members, ops, wa } = fixture(t);
  assert.throws(() => members.updateAccount({ id: bob, aliases: '123@lid' }), /Alias/);
  members.updateAccount({ id: bob, aliases: '222@lid' });
  await wa('222@lid', 'b!notify death Alex');
  await wa(alice, 'b!notify death Alex');
  await members.notifyPlayer('death', 'Alex', 'Alex fell');
  await wa(bob, 'b!notify death Alex off');
  let body;
  await ops.flush(async (chat, text, extra) => {
    body = { chat, text, ...extra };
    return { id: 'fixture' };
  });
  assert.deepEqual(body.mentions, [alice]);
  assert.ok(!body.text.includes(bob.split('@')[0]));
  assert.equal(body.chat, group);
});
test('spawn only provides positive sightings when global roster is unverified', (t) => {
  const { manager, add } = fixture(t),
    s = add(),
    now = Date.now();
  s.worldName = 'spawn';
  manager.observers.sample(now);
  assert.equal(manager.observers.status('Kurazim', now), 'unknown');
  s.bot.players.Kurazim = {};
  manager.observers.sample(now + 2000);
  assert.equal(manager.observers.status('Kurazim', now + 2000), 'online');
  delete s.bot.players.Kurazim;
  manager.observers.sample(now + 3000);
  manager.observers.sample(now + 19000);
  assert.equal(manager.observers.status('Kurazim', now + 19000), 'unknown');
});
test('ambiguous world ID waits for confirmation, old TPA is ignored, no blind route through unloaded chunks', (t) => {
  const { cfg, add } = fixture(t);
  cfg.server.worlds.resource = { ids: ['test:a'], confirmation: 'Resource ready' };
  const s = add();
  bindWorld(s);
  s.bot._client.emit('login', { worldName: 'test:a' });
  s.bot.emit('spawn');
  assert.equal(s.worldName, 'unknown');
  s.bot.emit('message', { json: { text: 'Resource ready' } }, 'chat');
  assert.equal(s.worldName, 'unknown');
  s.bot.emit('message', { json: { text: 'Resource ready' } }, 'system');
  assert.equal(s.worldName, 'resource');
  const d = { phase: 'ORBIT', air: true, tpa: true, allow: ['steve'] };
  assert.equal(
    acceptTPA(
      s,
      d,
      { tpaRequest: 'TPA {player}', accept: '/tpaccept {player}' },
      { timestamp: 1000, json: { text: 'TPA Steve' } },
      'system',
      null,
      90000,
    ),
    false,
  );
  assert.equal(flight.steer(s.bot, { x: 200, z: 30 }, 700).boost, false);
  assert.equal(flight.landingSite(s.bot), undefined);
});
test('radar history samples persist when a target keeps moving and observers do not duplicate alerts', (t) => {
  const { add, ely, ops, manager } = fixture(t);
  const a = add('A'),
    b = add('B'),
    now = Date.now();
  for (const s of [a, b]) {
    s.bot.players.Steve = {};
    s.bot.entities[3] = { type: 'player', username: 'Steve', position: new Vec3(0, 80, 0) };
  }
  ely.command(actor, 'target Steve');
  ely.command(actor, 'start');
  for (let i = 0; i < 20; i++) {
    for (const s of [a, b]) {
      s.bot.entities[3].position.x++;
      s.bot.entity.position.x += 4;
    }
    manager.observers.sample(now + i * 1000);
    ely.tick(now + i * 1000);
  }
  assert.equal(ops.get("SELECT count(*) n FROM observations WHERE bot='A'").n, 2);
  assert.equal(ops.get("SELECT count(*) n FROM outbox WHERE k LIKE 'target:%'").n, 1);
  assert.equal([a, b].filter((s) => ely.unit(s.inst).phase === 'ORBIT').length, 1);
});
