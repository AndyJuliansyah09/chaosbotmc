'use strict';

const { Vec3 } = require('vec3');
const kinds = { chest: 'normal', trapped_chest: 'trapped', ender_chest: 'ender' };

function describe(block, pos) {
  if (!block || !Object.hasOwn(kinds, block.name)) return { pos };
  const { facing, type } = block.getProperties();
  return { pos, kind: kinds[block.name], facing, half: type };
}

function attachChests(bot, socket) {
  const registry = bot.registry.blocksByStateId;
  const isChest = state => Object.hasOwn(kinds, registry[state]?.name || '');
  const chunks = new Set();

  function load({ x, z }) {
    const column = bot.world.getColumn(x >> 4, z >> 4);
    if (!column?.sections) return;
    const entries = [];
    const location = new Vec3(0, 0, 0);
    for (const [index, section] of column.sections.entries()) {
      if (!section || section.solidBlockCount === 0 ||
          (section.palette && !section.palette.some(isChest)) ||
          (typeof section.data?.value === 'number' && !isChest(section.data.value))) continue;
      const minY = (column.minY || 0) + index * 16;
      for (let y = minY; y < minY + 16; y++) {
        for (let i = 0; i < 256; i++) {
          location.set(i & 15, y, i >> 4);
          if (!isChest(column.getBlockStateId(location))) continue;
          const pos = location.offset(x, 0, z);
          entries.push(describe(bot.blockAt(pos), pos));
        }
      }
    }
    chunks.add(x + ',' + z);
    socket.emit('viewer:chests', { x, z, entries });
  }

  function update({ pos, stateId }) {
    const key = (Math.floor(pos.x / 16) * 16) + ',' + (Math.floor(pos.z / 16) * 16);
    if (chunks.has(key)) socket.emit('viewer:chest', isChest(stateId) ? describe(bot.blockAt(pos), pos) : { pos });
  }

  function unload({ x, z }) { chunks.delete(x + ',' + z); }

  return { load, update, unload };
}

module.exports = { attachChests };
