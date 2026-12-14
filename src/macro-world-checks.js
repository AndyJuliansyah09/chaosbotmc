'use strict';

const {Vec3} = require('vec3');
const validId = value => typeof value === 'string' && /^(?:[a-z0-9_.-]+:)?[a-z0-9_/.-]+$/i.test(value.trim()) && value.length <= 128;
const normalize = value => String(value ?? '').trim().toLowerCase().replace(/^minecraft:/,'');
const finite = (value,min,max) => Number.isFinite(value) && value >= min && value <= max;
const isTick = value => Number.isInteger(value) && finite(value,0,23999);

const checks = new Map([
  ['Player is online',{
    valid: c => typeof c.player === 'string' && !!c.player.trim() && c.player.length <= 64,
    test: (c,bot) => {
      const name = c.player.trim().toLowerCase();
      return Object.keys(bot.players ?? {}).some(username => username.toLowerCase() === name);
    },
  }],
  ['Near a spot',{
    valid: c => [c.x,c.y,c.z].every(value => finite(value,-30_000_000,30_000_000)) && finite(c.radius,0,128) &&
      (c.world == null || c.world === '' || validId(c.world)),
    test: (c,bot) => (!c.world || normalize(bot.game?.dimension) === normalize(c.world)) &&
      (bot.entity?.position?.distanceTo(new Vec3(c.x,c.y,c.z)) ?? Infinity) <= c.radius,
  }],
  ['In a world',{
    valid: c => validId(c.world),
    test: (c,bot) => normalize(bot.game?.dimension) === normalize(c.world),
  }],
  ['Time of day',{
    valid: c => isTick(c.fromTick) && isTick(c.toTick),
    test: (c,bot) => {
      const tick = bot.time?.timeOfDay;
      if (!isTick(tick)) return false;
      return c.fromTick <= c.toTick ? tick >= c.fromTick && tick <= c.toTick : tick >= c.fromTick || tick <= c.toTick;
    },
  }],
  ['Block in range',{
    valid: c => validId(c.block) && Number.isInteger(c.radius) && finite(c.radius,1,32),
    test: (c,bot) => {
      const name = normalize(c.block);
      const definition = bot.registry?.blocksByName?.[name];
      if (!Number.isInteger(definition?.id) || !bot.entity?.position) return false;
      return !!bot.findBlock({matching:definition.id,maxDistance:c.radius});
    },
  }],
]);

module.exports = checks;
