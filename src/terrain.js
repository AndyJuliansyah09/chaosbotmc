'use strict';

const textureIndex = new Map(require('./terrain-textures.json').map((name, i) => [name, i]));
const aliases = {water:'water_still', bubble_column:'water_still', lava:'lava_still', grass_block:'grass_block_top', snow_block:'snow', dirt_path:'dirt_path_top'};
function textureFor(name) {
  const base = name.replace(/_wall$|_stairs$|_slab$/, '');
  for (const key of [aliases[name], name + '_top', name, base + '_planks', base, base + 's']) {
    if (textureIndex.has(key)) return textureIndex.get(key);
  }
  return -1;
}
const cache = new WeakMap();
const materials = [
  [/water|bubble_column|kelp|seagrass/, '#508aa8'],
  [/lava|magma/, '#dc8541'],
  [/leaves|vine|cactus/, '#49765a'],
  [/grass_block|moss|farmland/, '#839963'],
  [/sandstone|sand$|birch_planks/, '#d1be91'],
  [/logs?|wood|planks|fence|barrel|chest/, '#a28160'],
  [/snow|quartz|calcite/, '#dee7e4'],
  [/ice/, '#a7cee0'],
  [/dirt|mud|podzol|root/, '#927456'],
  [/brick|granite|terracotta|netherrack/, '#a77569'],
  [/deepslate|blackstone|obsidian/, '#514e5a'],
];

module.exports = function terrain(bot) {
  if (!bot?.entity?.position || !bot.world) return null;
  const pos = bot.entity.position.floored();
  const size = 33, x0 = pos.x - 16, z0 = pos.z - 16;
  const dimension = bot.game.dimension;
  const previous = cache.get(bot);
  if (previous && previous.dimension === dimension && previous.y === pos.y && previous.map.x0 === x0 &&
      previous.map.z0 === z0 && Date.now() - previous.time < 3000) return previous.map;
  const map = sample(bot, pos, size, x0, z0, false).next().value;
  cache.set(bot, { dimension, y:pos.y, time:Date.now(), map });
  return map;
};

function* sample(bot, pos, size, x0, z0, wide) {
  const dimension = bot.game.dimension;
  let loadedChunks = 0;
  const palette = [null], textures = [-1], tints = [null], tiles = [], levels = [];
  const cursor = pos.clone();
  const min = Math.max(bot.game.minY ?? 0, pos.y - 32);
  const max = Math.min((bot.game.minY ?? 0) + (bot.game.height ?? 256) - 1, pos.y + 24);
  const colors = new Map();
  for (let z = z0; z < z0 + size; z++) {
    if (wide && (z - z0) % 8 === 0) yield;
    for (let x = x0; x < x0 + size; x++) {
      const column = bot.world.getColumn(x >> 4, z >> 4);
      if (column && !(x & 15) && !(z & 15)) loadedChunks++;
      let index = 0, level = 0;
      if (column) {
        cursor.x = x & 15; cursor.z = z & 15;
        for (cursor.y = max; cursor.y >= min; cursor.y--) {
          const state = column.getBlockStateId(cursor);
          if (!state) continue;
          const block = bot.registry.blocksByStateId[state];
          if (!block || (block.boundingBox === 'empty' && !/water|lava|kelp|seagrass|bubble_column/.test(block.name))) continue;
          if (!colors.has(block.id)) {
            const color = materials.find(([pattern]) => pattern.test(block.name))?.[1] || '#969897';
            colors.set(block.id, palette.length);
            palette.push(color);
            textures.push(textureFor(block.name));
            tints.push(/grass_block|leaves|vine/.test(block.name) ? '#76a64d' : /water|bubble_column/.test(block.name) ? '#497fc3' : null);
          }
          index = colors.get(block.id); level = cursor.y; break;
        }
      }
      tiles.push(index); levels.push(level);
    }
  }
  return { x0, z0, size, palette, textures, tints, tiles, levels, dimension, loadedChunks };
}

const wideCache = new WeakMap();
module.exports.wide = async function wide(bot) {
  if (!bot?.entity?.position || !bot.world) return null;
  const pos = bot.entity.position.floored();
  const x0 = ((pos.x >> 4) - 8) * 16, z0 = ((pos.z >> 4) - 8) * 16;
  const key = [bot.game.dimension, x0, z0, pos.y].join('/');
  const old = wideCache.get(bot);
  if (old?.key === key && Date.now() - old.time < 5000) return old.result;
  const result = (async () => {
    const iter = sample(bot, pos, 272, x0, z0, true);
    let part = iter.next();
    while (!part.done) {
      await new Promise(resolve => setImmediate(resolve));
      part = iter.next();
    }
    return part.value;
  })();
  wideCache.set(bot, {key, time:Date.now(), result});
  return result;
};

