'use strict';
// Auto-fish ala mod: gigitan -> reel -> lempar ulang. Cast/reel = packet use_item (bot.activateItem).
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const {selectFood,eat} = require('./macro-eat');

function startFishing(bot, o) {
  const cfg = o.cfg;
  const log = o.log;
  let bobber = null;
  let castAt = 0;
  let finishWait = null;
  let lastNoRod = 0;
  let active = null;
  let cancelDelay;
  const rest = ms => new Promise(resolve => {
    const timer=setTimeout(done,ms);
    function done() { clearTimeout(timer); cancelDelay=null; resolve(); }
    cancelDelay=done;
  });

  // Data durability tidak valid/tak ada -> anggap aman (Infinity)
  const rodLeft = (i) => {
    const max = Number(i.maxDurability);
    const used = Number(i.durabilityUsed);
    if (!Number.isFinite(max) || max <= 0 || !Number.isFinite(used) || used < 0 || used > max) return Infinity;
    return max - used;
  };
  const byLeft = (a, b) => (rodLeft(b) === rodLeft(a) ? 0 : rodLeft(b) > rodLeft(a) ? 1 : -1);

  function dumpInventory() {
    const list = bot.inventory.items().map((i) => `${i.name}x${i.count}`);
    log('Isi inventory:', list.length ? list.join(', ') : '(kosong)');
  }

  async function ensureRod() {
    const held = bot.heldItem;
    if (held && held.name === 'fishing_rod' && rodLeft(held) > cfg.rodMinLeft) return true;
    const best = bot.inventory.items().filter((i) => i.name === 'fishing_rod').sort(byLeft)[0];
    if (!best || rodLeft(best) <= cfg.rodMinLeft) {
      if (Date.now() - lastNoRod > 60000) {
        lastNoRod = Date.now();
        log('Tidak ada pancingan layak pakai. Menunggu...');
        dumpInventory();
      }
      return false;
    }
    log(`Pegang/ganti pancingan (sisa durability ${rodLeft(best)})`);
    await bot.equip(best, 'hand');
    await sleep(300);
    return true;
  }

  async function maybeEat() {
    if (o.autoEatAllowed?.()===false || bot.food === undefined || bot.food > cfg.eatBelow) return;
    const food = selectFood(bot);
    if (!food) return;
    log(`Makan ${food.name} (food=${bot.food})`);
    try {
      const eligible = () => o.enabled() && o.autoEatAllowed?.()!==false &&
        !bot.currentWindow && !bot.inventory.selectedItem && bot.food<=cfg.eatBelow;
      await eat(bot,food,AbortSignal.timeout(6500),eligible);
    } catch (e) {
      log('gagal makan:', e.message);
    }
  }

  const isBobber = (e) => e && (e.name === 'fishing_bobber' || e.name === 'fishing_hook');
  const splash = (n) => !!n && n.includes('fishing_bobber.splash');
  const bite = () => { if (bobber && finishWait && Date.now() - castAt > 2000) finishWait('bite'); };

  // Mineflayer emits entitySpawn before our packet listener, without the owner ID.
  bot._client.on('spawn_entity', packet => {
    if (!bot.entity || packet.objectData !== bot.entity.id || !castAt) return;
    const entity=bot.entities[packet.entityId];
    if (isBobber(entity)) bobber=entity;
  });
  bot.on('entityGone', (e) => {
    if (bobber && e.id === bobber.id) { bobber = null; if (finishWait) finishWait('lost'); }
  });
  bot.on('soundEffectHeard', (name, pos) => {
    if (bobber && splash(name) && pos && pos.distanceTo(bobber.position) < 2.5) bite();
  });
  bot.on('hardcodedSoundEffectHeard', (id, cat, pos) => {
    const s = bot.registry.sounds && bot.registry.sounds[id];
    if (bobber && s && splash(s.name) && pos && pos.distanceTo(bobber.position) < 2.5) bite();
  });
  bot._client.on('entity_velocity', ({entityId}) => {
    if (bobber && entityId===bobber.id && bobber.velocity?.y < -0.15) bite();
  });

  async function fishOnce() {
    // A pause can leave an existing cast in the water. Continue waiting on it.
    if (!bobber) {
      castAt = Date.now();
      bot.activateItem(); // lempar
    }
    const t0 = Date.now();
    while (!bobber && o.enabled() && Date.now() - t0 < 3000) await sleep(50);
    if (!o.enabled()) return;
    if (!bobber) return 3000;

    const result = await new Promise((resolve) => {
      const t = setTimeout(() => { finishWait = null; resolve('timeout'); }, cfg.biteTimeoutMs);
      finishWait = (why) => { clearTimeout(t); finishWait = null; resolve(why); };
    });
    if (result === 'lost' || result === 'paused' || !o.enabled()) return;
    await sleep(cfg.reelDelay);
    if (!o.enabled() || !bobber || bot.heldItem?.name!=='fishing_rod') return;
    bot.activateItem(); // tarik
    bobber=null;
    castAt=0;
    if (result === 'bite') o.onCaught();

  }

  (async function loop() {
    await sleep(1500);
    while (o.alive()) {
      if (!o.enabled()) { await sleep(1000); continue; }
      let delay = Math.max(cfg.recastDelay, 250);
      try {
        active = (async () => {
          await maybeEat();
          if (!o.enabled()) return;
          if (!(await ensureRod())) { delay = 30000; return; }
          if (o.enabled()) {
            o.onCast(true);
            try { delay = (await fishOnce()) || delay; }
            finally { o.onCast(false); }
          }
        })();
        await active;
      } catch (e) {
        log('loop fishing error:', e.message);
        delay = 3000;
      } finally { active = null; }
      if (o.alive()) await rest(delay);
    }
  })().catch((e) => log('fishing berhenti:', e.message));

  const wake = () => { cancelDelay?.(); if (finishWait) finishWait('paused'); };
  return { wake, busy: () => !!active, idle: () => active?.catch(() => {}) };
}

module.exports = { startFishing };
