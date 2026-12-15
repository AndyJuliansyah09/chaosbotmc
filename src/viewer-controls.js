'use strict';

const { Vec3 } = require('vec3');
const { RaycastIterator } = require('prismarine-world').iterators;
const { itemInfo } = require('./items');
const faces = [[0,-1,0], [0,1,0], [0,0,-1], [0,0,1], [-1,0,0], [1,0,0]];
const keys = ['forward', 'back', 'left', 'right', 'jump', 'sneak', 'sprint'];
const clamp = (n, limit) => Math.max(-limit, Math.min(limit, n));
const angleDelta = n => Math.atan2(Math.sin(n), Math.cos(n));

function targetAtCursor(bot, eye, ray, block) {
  let distance = Math.min(3, block?.intersect?.distanceTo(eye) ?? 3);
  const iterator = new RaycastIterator(eye, ray, distance);
  let target;
  for (const entity of Object.values(bot.entities)) {
    if (entity === bot.entity || !entity.position || !entity.width || !entity.height ||
        !['player', 'mob', 'animal', 'hostile', 'water_creature', 'ambient', 'living', 'passive'].includes(entity.type)) continue;
    if (entity.position.distanceTo(eye) > distance + entity.height + entity.width) continue;
    const half = entity.width / 2;
    const hit = iterator.intersect([[-half, 0, -half, half, entity.height, half]], entity.position);
    if (!hit) continue;
    const travel = hit.pos.minus(eye).dot(ray);
    if (travel < 0 || travel >= distance) continue;
    target = entity;
    distance = travel;
  }
  return target;
}

function describeItem(session, itemIcon, item) {
  const info = itemInfo(item);
  return info && {
    icon: session.customIcon?.(info) || itemIcon(session.bot.version, item.name),
    title: info.label, count: item.count,
    wear: item.maxDurability ? 1 - (item.durabilityUsed || 0) / item.maxDurability : null,
  };
}

function hotbarItems(session, itemIcon) {
  return Array.from({ length: 9 }, (_, i) =>
    describeItem(session, itemIcon, session.bot.inventory?.slots[36 + i]));
}

function attachControls(socket, session, valid, itemIcon) {
  const bot = session.bot;
  let state = 'off';
  let cancelled = false;
  let lastFrame = 0;
  let lastAction = 0;
  let busy = false;
  let usingItem = false;
  let previousHud;
  let inputMask = 0;
  let movementResume = 0;
  let previousWindow;
  let ownedWindow;
  let clicking = false;
  let openingUntil = 0;
  const onWindowOpen = (window) => {
    if (Date.now() > openingUntil || !canControl()) return;
    openingUntil = 0;
    ownedWindow = window;
    bot.clearControlStates();
    stopUse();
    sendWindow();
  };
  bot.on('windowOpen', onWindowOpen);

  function closeWindow() {
    if (ownedWindow && bot.currentWindow === ownedWindow) bot.closeWindow(ownedWindow);
    ownedWindow = null;
    sendWindow();
  }

  function itemData(item) {
    return describeItem(session, itemIcon, item);
  }

  function sendWindow() {
    const window = bot.currentWindow === ownedWindow && ownedWindow;
    const data = window ? {
      id: window.id, title: window.type.replace(/^minecraft:/, '').replaceAll('_', ' '),
      split: window.inventoryStart, items: window.slots.map(itemData), cursor: itemData(window.selectedItem),
    } : null;
    const signature = JSON.stringify(data);
    if (signature === previousWindow) return;
    previousWindow = signature;
    socket.emit('control:window', data);
  }

  socket.on('control:windowClose', (id) => {
    if (canControl() && id === ownedWindow?.id) closeWindow();
  });
  socket.on('control:windowClick', async (id, slot, button, shift, ack) => {
    if (typeof ack !== 'function') return;
    const window = ownedWindow;
    if (!canControl() || clicking || !window || bot.currentWindow !== window || id !== window.id ||
        !Number.isInteger(slot) || slot < 0 || slot >= window.slots.length || ![0, 1].includes(button)) {
      return ack({ error: 'Slot tidak tersedia.' });
    }
    clicking = true;
    try {
      const mode = shift === true && button === 0 ? 1 : 0;
      await bot.clickWindow(slot, button, mode);
      sendWindow();
      ack({ ok: true });
    } catch {
      ack({ error: 'Minecraft menolak perpindahan item.' });
    } finally { clicking = false; }
  });

  function stopUse() {
    if (usingItem) bot.deactivateItem();
    usingItem = false;
  }

  function release() {
    if (state === 'off') return;
    inputMask = 0;
    bot.clearControlStates();
    bot.jumpQueued = false;
    bot.stopDigging();
    stopUse();
    openingUntil = 0;
    closeWindow();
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

  function movement() {
    if (state !== 'on') return;
    const mask = bot.currentWindow || Date.now() < movementResume ? 0 : inputMask;
    const { isInWater, isCollidedHorizontally, pitch } = bot.entity;
    const forward = Boolean(mask & 1) && !(mask & 2);
    const sneak = Boolean(mask & 32);
    const exitWater = isInWater && forward && !sneak && ((isCollidedHorizontally && pitch > -.2) || pitch > .28);
    keys.forEach((key, i) => {
      let active = Boolean(mask & (1 << i));
      if (key === 'sprint') active &&= forward && !sneak && !isInWater;
      if (key === 'jump') active ||= exitWater;
      bot.setControlState(key, active);
    });
  }

  function recoverPosition() {
    if (state !== 'on') return;
    movementResume = Date.now() + 125;
    bot.clearControlStates();
    bot.jumpQueued = false;
  }

  bot.on('physicsTick', movement);
  bot.on('forcedMove', recoverPosition);

  socket.on('control:take', async () => {
    if (!valid() || state !== 'off' || session.inst?.cfg?.ely || session.manual) return;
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
  function lookAtAngles(yaw, pitch) {
    if (!Number.isFinite(yaw) || !Number.isFinite(pitch) || Math.abs(pitch) > Math.PI / 2 + .001) return;
    const nextYaw = bot.entity.yaw + angleDelta(yaw - bot.entity.yaw);
    if (Math.abs(nextYaw - bot.entity.yaw) < .001 && Math.abs(pitch - bot.entity.pitch) < .001) return;
    bot.look(nextYaw, pitch).catch(() => {});
  }

  socket.on('control:frame', (frame) => {
    if (!canControl() || !Array.isArray(frame) || (frame.length !== 3 && (frame.length !== 4 || frame[3] !== true))) return;
    const [mask, dyaw, dpitch] = frame;
    if (!Number.isInteger(mask) || mask < 0 || mask > 127 ||
        !Number.isFinite(dyaw) || !Number.isFinite(dpitch)) return;
    const now = Date.now();
    if (now - lastFrame < (frame[3] ? 14 : 20)) return;
    lastFrame = now;
    if (ownedWindow && bot.currentWindow === ownedWindow) return;
    inputMask = mask;
    if (frame[3]) lookAtAngles(dyaw, dpitch);
    else if (dyaw || dpitch) lookAtAngles(
      bot.entity.yaw + clamp(dyaw, 0.65),
      clamp(bot.entity.pitch + clamp(dpitch, 0.65), Math.PI / 2),
    );
    movement();
  });

  socket.on('control:action', async (action, slot, view) => {
    if (!canControl() || bot.currentWindow) return;
    if (action === 'primary-up') return bot.stopDigging();
    if (action === 'use-up') return stopUse();
    if (action === 'slot') {
      if (Number.isInteger(slot) && slot >= 0 && slot < 9 && slot !== bot.quickBarSlot) bot.setQuickBarSlot(slot);
      return;
    }
    if (action !== 'primary' && action !== 'use') return;
    const now = Date.now();
    if (now - lastAction < 65 || (busy && action === 'use')) return;
    lastAction = now;
    if (Array.isArray(view) && view.length === 2) lookAtAngles(view[0], view[1]);
    if (action === 'primary' && bot.targetDigBlock) bot.stopDigging();
    try {
      const { position, eyeHeight, height, yaw, pitch } = bot.entity;
      const eye = position.offset(0, eyeHeight ?? height, 0);
      const ray = new Vec3(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
      const block = bot.world.raycast(eye, ray, 4.5);
      if (action === 'primary') {
        const entity = targetAtCursor(bot, eye, ray, block);
        if (entity) bot.attack(entity);
        else if (block && bot.canDigBlock(block)) await bot.dig(block, 'ignore');
        else bot.swingArm();
      } else {
        busy = true;
        const face = faces[block?.face];
        if (face && !bot.controlState.sneak &&
            /(?:^|_)(chest|barrel|door|trapdoor|gate|button|lever|furnace|crafting_table|hopper|dropper|dispenser|smoker|brewing_stand|shulker_box)$/.test(block.name)) {
          openingUntil = Date.now() + 2500;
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
      if (action === 'use') busy = false;
    }
  });

  function hud() {
    const items = hotbarItems(session, itemIcon);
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
    sendWindow();
  }, 100);
  timer.unref();
  hud();
  socket.once('disconnect', () => {
    clearInterval(timer);
    bot.off('windowOpen', onWindowOpen);
    bot.off('physicsTick', movement);
    bot.off('forcedMove', recoverPosition);
    release();
  });
}

module.exports = { attachControls, hotbarItems };
