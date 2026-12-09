'use strict';
// Lobby -> survival lewat item hotbar + menu chest.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function waitAny(bot, events, ms) {
  return new Promise((resolve) => {
    const fns = {};
    const done = (v) => {
      clearTimeout(t);
      events.forEach((e) => bot.removeListener(e, fns[e]));
      resolve(v);
    };
    const t = setTimeout(() => done(null), ms);
    events.forEach((e) => { fns[e] = () => done(e); bot.on(e, fns[e]); });
  });
}

function waitWindow(bot, ms) {
  return new Promise((resolve) => {
    const f = (w) => { clearTimeout(t); bot.removeListener('windowOpen', f); resolve(w); };
    const t = setTimeout(() => { bot.removeListener('windowOpen', f); resolve(null); }, ms);
    bot.on('windowOpen', f);
  });
}

function plain(v) {
  try {
    const s = typeof v === 'string' ? v : JSON.stringify(v);
    const out = [];
    const re = /"(?:text|value)":"((?:[^"\\]|\\.)*)"/g;
    let m;
    while ((m = re.exec(s))) out.push(m[1]);
    return (out.join('') || s || '').slice(0, 40);
  } catch (_) { return ''; }
}

function dumpWindow(win, log) {
  let title = win.title;
  try { title = typeof title === 'string' ? title : JSON.stringify(title); } catch (_) {}
  log(`Menu terbuka: tipe=${win.type} judul=${String(title).slice(0, 80)}`);
  const end = win.inventoryStart || 27;
  const items = [];
  for (let i = 0; i < end; i++) {
    const it = win.slots[i];
    if (it && !/glass_pane$/.test(it.name)) {
      const cn = it.customName ? ` "${plain(it.customName)}"` : '';
      items.push(`${i}:${it.displayName || it.name}${cn}`);
    }
  }
  log('Isi menu:', items.join(' | ') || '(kosong)');
}

/**
 * o: { hotbar, slot, expectItem|null, log, dead() }
 * Sukses jika: item yang diharapkan baru muncul (mis. fishing_rod), atau (tanpa expectItem)
 * inventory berubah. Login atau respawn juga menandakan perpindahan sesi/dunia.
 */
async function goToSurvival(bot, o) {
  const sig = () => bot.inventory.items().map((i) => i.name + i.count).sort().join(',');
  const hasExpected = () => !!o.expectItem && bot.inventory.items().some((i) => i.name === o.expectItem);

  for (let attempt = 1; attempt <= 3 && !o.dead(); attempt++) {
    try {
      bot.setQuickBarSlot(o.hotbar);
      await sleep(500);
      const winP = waitWindow(bot, 5000);
      bot.activateItem();
      const win = await winP;
      if (!win) { o.log(`Menu belum terbuka (percobaan ${attempt}/3)`); await sleep(2000); continue; }

      await sleep(800);
      dumpWindow(win, o.log);
      const before = sig();
      const hadExpected = hasExpected();
      const loadoutChanged = () => o.expectItem ? !hadExpected && hasExpected() : sig() !== before;
      const pk = {};
      const onPk = (d, m) => { const k = `${m.state}:${m.name}`; pk[k] = (pk[k] || 0) + 1; };
      if (o.debug) bot._client.on('packet', onPk);
      const moved = waitAny(bot, ['login', 'respawn'], 15000);
      o.log(`Klik slot menu ${o.slot}`);
      await Promise.race([bot.clickWindow(o.slot, 0, 0), sleep(3000)]).catch(() => {});
      const ev = await moved;
      if (o.debug) {
        const noise = /^play:(map_chunk|chunk_|light|entity_|rel_entity|update_time|keep_alive|player_info|unload_chunk|world_particles|sound|set_slot|window_items)/;
        const names = Object.entries(pk).filter(([k]) => !noise.test(k)).map(([k, c]) => `${k}×${c}`);
        o.log(`[debug] state klien=${bot._client.state}; paket setelah klik: ${names.join(', ') || '(tidak ada)'}`);
      }
      o.log(ev ? `Terdeteksi perpindahan (event: ${ev})` : 'Tidak ada event perpindahan, cek lewat inventory...');

      const t0 = Date.now();
      let ok = false;
      while (Date.now() - t0 < 20000 && !o.dead()) {
        if (loadoutChanged()) { ok = true; break; }
        await sleep(500);
      }
      if (o.debug) bot._client.removeListener('packet', onPk);
      if (ok) { o.log('Perpindahan terkonfirmasi.'); await sleep(2000); return true; }
      if (ev) { o.log('Sudah pindah tapi item yang diharapkan tidak ada di inventory.'); return true; }
      if (o.debug) bot._client.removeListener('packet', onPk);
      o.log('Belum terkonfirmasi, menunggu 25 dtk lagi (proxy bisa lambat) sebelum mengulang...');
      const t1 = Date.now();
      while (Date.now() - t1 < 25000 && !o.dead()) {
        if (loadoutChanged()) { o.log('Perpindahan terkonfirmasi (lambat).'); await sleep(2000); return true; }
        await sleep(500);
      }
      o.log(`Belum pindah (percobaan ${attempt}/3), ulangi...`);
    } catch (e) {
      o.log('goToSurvival error:', e.message);
      await sleep(2000);
    }
  }
  o.log('Gagal memastikan perpindahan ke survival.');
  return false;
}

module.exports = { goToSurvival };
