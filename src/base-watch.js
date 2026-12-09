'use strict';

// Passive observations use only entities and block updates delivered to this client.
module.exports = function observeBase(session) {
  const { bot, inst } = session;
  const events = inst.baseLog;
  function record(text, pos) {
    if (session.dead || !pos) return;
    const entry = {bot:inst.name, ts:Date.now(), text, dimension:bot.game.dimension,
      x:Math.floor(pos.x), y:Math.floor(pos.y), z:Math.floor(pos.z)};
    events.push(entry);
    if (events.length > 100) events.shift();
    return entry;
  }
  let batch;
  bot.on('entitySpawn', e => {
    if (e !== bot.entity && e.username) record(e.username + ' masuk area render', e.position);
  });
  bot.on('entityGone', e => {
    if (e !== bot.entity && e.username) record(e.username + ' keluar area render', e.position);
  });
  bot.on('blockUpdate', (before, after) => {
    if (!before || !after || before.type === after.type || session.dead) return;
    if (batch && Date.now() - batch.ts < 1000 && batch.dimension === bot.game.dimension) {
      batch.count++; return;
    }
    batch = record(before.name + ' → ' + after.name, after.position);
    if (batch) batch.count = 1;
  });
  bot.on('entityHurt', (victim, attacker) => {
    if (!victim) return;
    if (attacker && victim !== attacker && (victim === bot.entity || attacker === bot.entity)) session.combatAt = Date.now();
    if (victim.username || attacker?.username) {
      const target = victim.username || victim.displayName || victim.name || 'Entitas';
      const source = attacker?.username || attacker?.displayName;
      record(source ? source + ' menyerang ' + target : target + ' terkena damage', victim.position);
    }
  });
};

