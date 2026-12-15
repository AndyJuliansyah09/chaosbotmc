'use strict';
const { Vec3 } = require('vec3');
const { clamp, chunk, column } = require('./patrol');
const { remainingDurability } = require('./macro-mining');
const { formatMinecraftChat } = require('./minecraft-chat');
const { setTimeout: sleep } = require('node:timers/promises');

const rocket = (i) => i?.name === 'firework_rocket';
const torso = (b) => b.inventory?.slots[b.getEquipmentDestSlot('torso')];
function percent(b, i) {
  if (i?.name !== 'elytra') return 0;
  const max =
    i.components?.find((c) => /^(minecraft:)?max_damage$/.test(c.type))?.data ||
    i.maxDurability ||
    b.registry?.items[i.type]?.maxDurability;
  return max ? Math.floor((100 * (remainingDurability(b, i, { item: 'elytra' }) || 0)) / max) : 0;
}
// Leave enough flight time to descend even without Unbreaking. The flat-world
// simulation descends ~4 blocks/sec. Use 3 and the lowest possible terrain.
function reserve(b, height = b.entity.position.y) {
  const y = Math.max(height, b.entity.position.y);
  const max = torso(b)?.maxDurability || 432;
  return Math.max(15, Math.ceil((100 * ((y - (b.game.minY ?? 0)) / 3 + 25)) / max));
}
function supplies(b) {
  const items = b.inventory.items();
  return {
    reserve: reserve(b),
    rockets: items.filter(rocket).reduce((n, i) => n + i.count, 0),
    wings: percent(b, torso(b)),
    spare: items.filter((i) => percent(b, i) > 20).length,
  };
}
function usableSpare(b, required) {
  return b.inventory.items().some((i) => percent(b, i) > required);
}
function guarded(s, ms = 10000) {
  const b = s.bot,
    until = Date.now() + ms;
  return () => {
    if (s.dead || s.inst.session !== s || b !== s.bot || !b.entity?.onGround || b.health <= 0)
      throw Error('Sesi atau posisi berubah');
    if (Date.now() > until) throw Error('Waktu operasi habis');
  };
}
async function limit(task, ms = 8000) {
  let timer;
  try {
    return await Promise.race([
      task,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('Operasi timeout')), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
async function equip(s, required = 20, check = guarded(s)) {
  const b = s.bot;
  check();
  if (b.currentWindow || b.inventory.selectedItem) throw Error('Inventory sedang digunakan');
  if (percent(b, torso(b)) <= required) {
    const wing = b.inventory
      .items()
      .filter((i) => percent(b, i) > required)
      .sort((x, y) => percent(b, y) - percent(b, x))[0];
    if (!wing) throw Error('Elytra cadangan habis');
    await limit(b.equip(wing, 'torso'));
    check();
    if (percent(b, torso(b)) <= required) throw Error('Pemasangan Elytra gagal');
  }
  if (!rocket(b.heldItem)) {
    const item = b.inventory.items().find(rocket);
    if (!item) throw Error('Firework habis');
    await limit(b.equip(item, 'hand'));
    check();
    if (!rocket(b.heldItem)) throw Error('Firework belum terpasang');
  }
}
function awaitResult(bot, event, test, command, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(Error('Konfirmasi server timeout')), ms);
    const end = () => finish(Error('Sesi terputus'));
    function finish(error, value) {
      clearTimeout(timer);
      bot.off(event, listener);
      bot.off('end', end);
      error ? reject(error) : resolve(value);
    }
    function listener(...args) {
      try {
        const value = test(...args);
        if (value) finish(null, value);
      } catch (e) {
        finish(e);
      }
    }
    bot.on(event, listener);
    bot.once('end', end);
    try {
      bot.chat(command);
    } catch (e) {
      finish(e);
    }
  });
}
async function setHome(s, rules) {
  if (!rules.homeSuccess) throw Error('Konfirmasi sethome belum dikonfigurasi');
  const b = s.bot,
    check = guarded(s, 35000),
    p = b.entity.position.clone(),
    epoch = s.worldEpoch;
  for (let i = 0; i < 3; i++) {
    check();
    if (epoch !== s.worldEpoch || p.distanceTo(b.entity.position) > 2) throw Error('Lokasi home berubah');
    try {
      await awaitResult(
        b,
        'message',
        (m, pos, sender) =>
          pos === 'system' &&
          !sender &&
          formatMinecraftChat((m.unsigned || m).json, b.registry.language).text.trim() === rules.homeSuccess,
        rules.setHome || '/sethome elybot',
        10000,
      );
      check();
      if (epoch !== s.worldEpoch || p.distanceTo(b.entity.position) > 2) throw Error('Lokasi berubah');
      return { x: p.x, y: p.y, z: p.z, world: s.worldName };
    } catch (e) {
      if (i === 2 || !e.message.includes('timeout')) throw e;
      await sleep(1200);
    }
  }
}
async function teleport(s, cmd, world, home) {
  if (!cmd || !world || world === 'unknown') throw Error('Tujuan teleport belum dikonfigurasi');
  const b = s.bot;
  for (let i = 0; i < 2; i++) {
    guarded(s)();
    const from = b.entity.position.clone(),
      epoch = s.worldEpoch;
    b.chat(cmd);
    for (let t = 0; t < 100; t++) {
      await sleep(200);
      if (s.dead || s.inst.session !== s) throw Error('Sesi terputus');
      const p = b.entity?.position;
      if (!p || s.changingWorld || s.worldName !== world || !b.entity.onGround) continue;
      if (home && Math.hypot(p.x - home.x, p.y - home.y, p.z - home.z) > 8) continue;
      if (
        s.worldEpoch !== epoch ||
        p.distanceTo(from) > 3 ||
        (home && p.distanceTo(new Vec3(home.x, home.y, home.z)) < 2)
      )
        return;
    }
    if (s.worldEpoch !== epoch || b.entity.position.distanceTo(from) > 3) break;
  }
  throw Error('Teleport belum terverifikasi');
}
function titleOf(w) {
  let title = w.title;
  if (typeof title === 'string')
    try {
      title = JSON.parse(title);
    } catch {}
  return formatMinecraftChat(title?.json || title).text.trim();
}
async function refill(s, rules) {
  if (!rules.vaultTitle) throw Error('Judul vault belum dikonfigurasi');
  const b = s.bot,
    check = guarded(s, 55000);
  check();
  if (b.currentWindow || b.inventory.selectedItem) throw Error('Window sedang digunakan');
  let w;
  try {
    for (let i = 0; i < 3; i++) {
      check();
      if (b.currentWindow) throw Error('Window sudah terbuka');
      try {
        w = await awaitResult(b, 'windowOpen', (window) => window, rules.vault || '/pv 1', 10000);
        break;
      } catch (e) {
        if (i === 2 || !e.message.includes('timeout')) throw e;
        await sleep(1200);
      }
    }
    await sleep(400);
    check();
    if (
      w !== b.currentWindow ||
      titleOf(w) !== rules.vaultTitle ||
      !/^((minecraft:)?(generic_9x[1-6]|chest))$/.test(w.type) ||
      !(w.inventoryStart > 0 && w.inventoryStart <= 54) ||
      w.selectedItem
    )
      throw Error('Window vault tidak cocok');
    const count = () =>
      w.slots
        .slice(w.inventoryStart, w.inventoryEnd)
        .filter(rocket)
        .reduce((n, i) => n + i.count, 0);
    const before = count();
    for (let slot = 0; slot < w.inventoryStart; slot++) {
      check();
      if (w !== b.currentWindow || w.selectedItem) throw Error('Window berubah');
      if (!rocket(w.slots[slot])) continue;
      const old = count();
      if (
        !w.slots
          .slice(w.inventoryStart, w.inventoryEnd)
          .some((i) => !i || (rocket(i) && i.count < (i.stackSize ?? 64)))
      )
        break;
      // Shift-click only a verified rocket slot. Never transfer other types or drop a cursor stack.
      await limit(b.clickWindow(slot, 0, 1), 3500);
      await sleep(150);
      if (count() === old && !w.slots.slice(w.inventoryStart, w.inventoryEnd).some((i) => !i)) break;
    }
    check();
    if (w !== b.currentWindow || count() <= before)
      throw Error('Vault kosong, dibatasi atau inventory penuh');
    const after = count();
    b.closeWindow(w);
    await sleep(400);
    check();
    if (supplies(b).rockets < after || supplies(b).rockets < 64)
      throw Error('Firework belum cukup atau transfer gagal');
  } finally {
    if (w && b.currentWindow === w && !w.selectedItem) b.closeWindow(w);
  }
}
const bad = /lava|water|magma|cactus|campfire|powder_snow|leaves|fire|berry|dripstone|cobweb/;
function surface(b, x, z) {
  const col = column(b, chunk(x), chunk(z));
  if (!col) return;
  const low = b.game.minY ?? 0,
    v = new Vec3(x & 15, 0, z & 15);
  for (v.y = low + (b.game.height || 256) - 1; v.y >= low; v.y--) {
    const id = col.getBlockStateId(v);
    if (!id) continue;
    const block = b.registry.blocksByStateId[id];
    if (!block || bad.test(block.name)) return;
    if (block.boundingBox === 'block') return v.y + 1;
  }
}
function landingSite(b) {
  const p = b.entity.position;
  for (let r = 0; r <= 64; r += 8)
    for (let k = 0; k < (r ? 12 : 1); k++) {
      const x = Math.floor(p.x + r * Math.cos((k * Math.PI) / 6)),
        z = Math.floor(p.z + r * Math.sin((k * Math.PI) / 6)),
        y = surface(b, x, z);
      if (y == null || y > p.y + 1) continue;
      let ok = true;
      for (let i = -3; i <= 3 && ok; i++)
        for (let j = -3; j <= 3; j++)
          if (surface(b, x + i, z + j) !== y) {
            ok = false;
            break;
          }
      if (ok) return { x: x + 0.5, y, z: z + 0.5 };
    }
}
function clear(b, yaw, pitch, reach, landing = false) {
  const p = b.entity.position,
    ceiling = (b.game.minY ?? 0) + (b.game.height || 256);
  for (let d = 1; d <= reach; d++) {
    const x = p.x - Math.sin(yaw) * d,
      z = p.z - Math.cos(yaw) * d,
      y = p.y + Math.tan(pitch) * d;
    if (!column(b, chunk(x), chunk(z))) return false;
    if (y > ceiling + 2) continue;
    for (const off of landing || b.entity.onGround ? [0, 1] : [-1, 0, 1]) {
      const block = b.blockAt(new Vec3(x, y + off, z), false);
      if (!block || block.boundingBox === 'block' || bad.test(block.name)) return false;
    }
  }
  return true;
}
function orbit(p, center, r = 44) {
  const a = Math.atan2(p.z - center.z, p.x - center.x) + 0.7;
  return { x: center.x + r * Math.cos(a), z: center.z + r * Math.sin(a) };
}
function steer(b, goal, height, landing = false) {
  const e = b.entity,
    p = e.position,
    speed = Math.hypot(e.velocity.x, e.velocity.z);
  const heading = Math.atan2(p.x - goal.x, p.z - goal.z);
  const desired = landing
    ? clamp((height - p.y) * 0.013, -0.28, 0.12)
    : clamp((height - p.y) * 0.025, -0.22, 0.65);
  const pitch = e.pitch + clamp(desired - e.pitch, -0.1, 0.1);
  const reach = clamp(speed * 24, 12, 44);
  const angle = (x) => Math.atan2(Math.sin(x), Math.cos(x));
  const options = [0, 0.48, -0.48, 1, -1, 1.6, -1.6, Math.PI];
  let yaw,
    found = false;
  for (const off of options) {
    const dir = heading + off;
    if (clear(b, dir, pitch, reach, landing)) {
      yaw = dir;
      found = true;
      break;
    }
  }
  const next = e.yaw + clamp(angle((yaw ?? e.yaw + 0.6) - e.yaw), -0.32, 0.32);
  const safe = found && clear(b, next, pitch, reach, landing);
  b.look(next, safe ? pitch : Math.min(0.33, e.pitch + 0.1), true).catch(() => {});
  return {
    safe,
    boost:
      safe &&
      !landing &&
      !b.fireworkRocketDuration &&
      (speed < 0.86 || p.y < height - 12) &&
      Math.abs(angle(heading - next)) < 0.52,
  };
}
module.exports = {
  usableSpare,
  reserve,
  supplies,
  rocket,
  equip,
  limit,
  setHome,
  refill,
  teleport,
  landingSite,
  orbit,
  steer,
  clear,
  surface,
};
