'use strict';

const { Vec3 } = require('vec3');
const faces = [[0,-1,0], [0,1,0], [0,0,-1], [0,0,1], [-1,0,0], [1,0,0]];
const keys = ['forward', 'back', 'left', 'right', 'jump', 'sneak', 'sprint'];
const clamp = (n, limit) => Math.max(-limit, Math.min(limit, n));

function attachControls(socket, session, valid, itemIcon) {
  const bot = session.bot;
  let state = 'off';
  let cancelled = false;
  let lastFrame = 0;
  let lastAction = 0;
  let busy = false;
  let usingItem = false;
  let previousHud;

  function stopUse() {
    if (usingItem) bot.deactivateItem();
    usingItem = false;
  }

  function release() {
    if (state === 'off') return;
    bot.clearControlStates();
    bot.stopDigging();
    stopUse();
    if (state === 'starting') {
      cancelled = true;
    } else {
      state = 'off';
      session.setManual(false);
    }
    if (socket.connected) socket.emit('control:state', 'off');
  }

  function canControl() {
    if (!valid()) release();
    return state === 'on';
  }

  socket.on('control:take', async () => {
    if (!valid() || state !== 'off' || session.manual) return;
    state = 'starting';
    cancelled = false;
    try {
      await session.setManual(true);
      state = 'on';
      if (cancelled || !socket.connected || !valid()) return release();
      lastFrame = Date.now() - 20;
      socket.emit('control:state', 'on');
    } catch {
      state = 'on';
      release();
    }
  });
  socket.on('control:release', release);
  socket.on('control:frame', (frame) => {
    if (!canControl() || !Array.isArray(frame) || frame.length !== 3) return;
    const [mask, dyaw, dpitch] = frame;
    if (!Number.isInteger(mask) || mask < 0 || mask > 127 ||
        !Number.isFinite(dyaw) || !Number.isFinite(dpitch)) return;
    const now = Date.now();
    if (now - lastFrame < 20) return;
    lastFrame = now;
    keys.forEach((key, i) => bot.setControlState(key, Boolean(mask & (1 << i))));
    if (dyaw || dpitch) {
      const yaw = bot.entity.yaw + clamp(dyaw, 0.65);
      const pitch = clamp(bot.entity.pitch + clamp(dpitch, 0.65), Math.PI / 2);
      bot.look(yaw, pitch).catch(() => {});
    }
  });

  socket.on('control:action', async (action, slot) => {
    if (!canControl()) return;
    if (action === 'primary-up') return bot.stopDigging();
    if (action === 'use-up') return stopUse();
    const now = Date.now();
    if (now - lastAction < 85) return;
    lastAction = now;
    if (action === 'slot') {
      if (Number.isInteger(slot) && slot >= 0 && slot < 9) bot.setQuickBarSlot(slot);
      return;
    }
    if (busy || (action !== 'primary' && action !== 'use')) return;
    busy = true;
    try {
      const { position, eyeHeight, height, yaw, pitch } = bot.entity;
      const eye = position.offset(0, eyeHeight ?? height, 0);
      const ray = new Vec3(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
      const block = bot.world.raycast(eye, ray, 4.5);
      if (action === 'primary') {
        const entity = bot.entityAtCursor(3);
        if (entity) bot.attack(entity);
        else if (block && bot.canDigBlock(block)) await bot.dig(block, true, 'raycast');
        else bot.swingArm();
      } else {
        const face = faces[block?.face];
        if (face && !bot.controlState.sneak &&
            /(?:^|_)(chest|barrel|door|trapdoor|gate|button|lever|furnace|crafting_table|hopper|shulker_box)$/.test(block.name)) {
          await bot.activateBlock(block, new Vec3(...face), block.intersect.minus(block.position));
        } else if (face && bot.registry.blocksByName[bot.heldItem?.name]) {
          await bot.placeBlock(block, new Vec3(...face));
        } else if (bot.heldItem) {
          bot.activateItem();
          usingItem = true;
        }
      }
    } catch {
      // The server can reject a world action or cancel it when control is released.
    } finally {
      busy = false;
    }
  });

  function hud() {
    const items = Array.from({ length: 9 }, (_, i) => {
      const item = bot.inventory.slots[36 + i];
      return item && {
        icon: itemIcon(bot.version, item.name), title: item.displayName, count: item.count,
        wear: item.maxDurability ? 1 - (item.durabilityUsed || 0) / item.maxDurability : null,
      };
    });
    const data = { items, selected: bot.quickBarSlot, health: bot.health, food: bot.food };
    const signature = JSON.stringify(data);
    if (signature !== previousHud) {
      previousHud = signature;
      socket.emit('control:hud', data);
    }
  }

  const timer = setInterval(() => {
    if (!valid()) return release();
    if (state === 'on' && Date.now() - lastFrame > 800) release();
    hud();
  }, 100);
  timer.unref();
  hud();
  socket.once('disconnect', () => {
    clearInterval(timer);
    release();
  });
}

module.exports = { attachControls };
