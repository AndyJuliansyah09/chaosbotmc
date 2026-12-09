'use strict';
// Auto-fish ala mod: gigitan -> reel -> lempar ulang. Cast/reel = packet use_item (bot.activateItem).
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const BAD_FOOD = new Set([
  'pufferfish', 'spider_eye', 'poisonous_potato', 'rotten_flesh', 'chicken',
  'chorus_fruit', 'suspicious_stew', 'golden_apple', 'enchanted_golden_apple',
]);

function startFishing(bot, o) {
  const cfg = o.cfg;
  const log = o.log;
  let bobber = null;
  let castAt = 0;
  let finishWait = null;
  let lastNoRod = 0;
  let active = null;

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
    if (bot.food === undefined || bot.food > cfg.eatBelow) return;
    const byName = bot.registry.foodsByName;
    const food = bot.inventory.items()
      .filter((i) => byName[i.name] && !BAD_FOOD.has(i.name))
      .sort((a, b) => byName[b.name].foodPoints - byName[a.name].foodPoints)[0];
    if (!food) return;
    log(`Makan ${food.name} (food=${bot.food})`);
    try {
      await bot.equip(food, 'hand');
      if (!o.enabled()) return;
      await Promise.race([bot.consume(), sleep(5000)]);
    } catch (e) {
      log('gagal makan:', e.message);
    }
  }

  const isBobber = (e) => e && (e.name === 'fishing_bobber' || e.name === 'fishing_hook');
  const splash = (n) => !!n && n.includes('fishing_bobber.splash');
  const bite = () => { if (bobber && finishWait && Date.now() - castAt > 2000) finishWait('bite'); };

  bot.on('entitySpawn', (e) => {
    if (isBobber(e) && bot.entity && e.position.distanceTo(bot.entity.position) < 3) bobber = e;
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
  bot.on('entityVelocity', (e) => {
    if (bobber && e.id === bobber.id && e.velocity && e.velocity.y < -0.15) bite();
  });

  async function fishOnce() {
    bobber = null;
    bot.activateItem(); // lempar
    castAt = Date.now();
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
    if (!o.enabled()) return;
    bot.activateItem(); // tarik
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
      await sleep(delay);
    }
  })().catch((e) => log('fishing berhenti:', e.message));

  const wake = () => { if (finishWait) finishWait('paused'); };
  return { wake, idle: () => active?.catch(() => {}) };
}

module.exports = { startFishing };
