const { Physics, PlayerState } = require('prismarine-physics');
const { Vec3 } = require('vec3');
const { EventEmitter } = require('node:events');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { pilot } = require('../src/ely-pilot');
const { Patrol } = require('../src/patrol');
const { openOperations } = require('../src/operations');
const registry = require('minecraft-data')('1.20.1');
const world = {
  getBlock(p) {
    const position = p.floored();
    const solid = position.y <= 63;
    return {
      position,
      boundingBox: solid ? 'block' : 'empty',
      name: solid ? 'stone' : 'air',
      type: solid ? 1 : 0,
      shapes: solid ? [[0, 0, 0, 1, 1, 1]] : [],
    };
  },
  getColumn() {
    return { getBlockStateId: (p) => (p.y === 63 ? 1 : 0) };
  },
};
const physics = Physics(registry, world);
test('flat world physics: take off, climb to Y700, zigzag sweep 4096 columns, land', () => {
  const e = {
    position: new Vec3(0, 64, 0),
    velocity: new Vec3(0, 0, 0),
    onGround: true,
    elytraFlying: false,
    pitch: 0,
    yaw: 0,
    attributes: {},
    effects: {},
  };
  const rockets = { name: 'firework_rocket', count: 800 };
  let controls = {
    forward: false,
    back: false,
    left: false,
    right: false,
    sprint: false,
    sneak: false,
    jump: false,
  };
  const b = Object.assign(new EventEmitter(), {
    jumpTicks: 0,
    jumpQueued: false,
    entity: e,
    version: '1.20.1',
    game: { minY: -64, height: 384 },
    world,
    registry,
    health: 20,
    fireworkRocketDuration: 0,
    getEquipmentDestSlot: () => 6,
    inventory: {
      slots: { 6: { name: 'elytra', maxDurability: 432, durabilityUsed: 1 } },
      items: () => [rockets],
    },
    heldItem: rockets,
    activateItem() {
      if (e.elytraFlying) {
        b.fireworkRocketDuration = 24;
        rockets.count--;
      }
    },
    blockAt: (p) => world.getBlock(p),
    clearControlStates() {
      controls = {};
    },
    setControlState(k, v) {
      controls[k] = v;
    },
    look: async (yaw, pitch) => {
      e.yaw = yaw;
      e.pitch = pitch;
    },
    elytraFly: async () => {
      if (!e.onGround && e.velocity.y < 0) e.elytraFlying = true;
    },
  });
  const db = openOperations(':memory:', { members: { accounts: [] } });
  const config = { area: [-512, -512, 511, 511], altitude: 700 };
  const p = pilot({ config, db, rules: {}, group: () => null, radar: { release() {} }, save() {} });
  const s = { bot: b, booted: true, worldName: 'survival', inst: {} },
    d = { name: 'fixture', mode: 'run', world: 'survival' };
  s.inst.session = s;
  const m = new Patrol(db, 'test', config.area);
  m.assign(['fixture'], 6);
  const t = Date.now();
  p.bind(s, d);
  let max = 0,
    low = 10000,
    done = false,
    over = 0,
    at;
  for (let i = 0; i < 14000; i++) {
    const now = t + i * 50;
    if (i === 120 && max < 70) break;
    if (i % 4 === 0) {
      if (e.elytraFlying && Math.abs(e.position.y - 700) < 24) m.scan(b, 6, now);
      const dest = m.waypoint('fixture', e.position);
      if (m.n === m.box.total && !done) {
        done = true;
        d.mode = 'stop';
      }
      p.step(s, d, now, dest, null, false);
    }
    if (e.elytraFlying) controls.jump = false;
    if (!e.onGround && e.velocity.y < 0 && d.phase === 'TAKEOFF') p.glide(s, d, now);
    if (!Number.isFinite(e.position.x)) throw Error('bad state');
    const state = new PlayerState(b, controls);
    physics.simulatePlayer(state, world).apply(b);
    max = Math.max(max, e.position.y);
    if (d.phase === 'PATROL') {
      low = Math.min(low, e.position.y);
      over = Math.max(over, Math.abs(e.position.x) - 512, Math.abs(e.position.z) - 512);
    }
    if (e.onGround && done) {
      at = i;
      break;
    }
  }
  assert.ok(max >= 700 && max < 730);
  assert.ok(low > 680);
  assert.equal(over, 0);
  assert.ok(done && at < 14000);
  assert.equal(m.n, 4096);
  assert.equal(e.position.y, 64);
  db.db.close();
});
