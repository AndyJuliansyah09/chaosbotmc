'use strict';
const { Patrol, bounds } = require('./patrol');
const { radar } = require('./ely-radar');
const { pilot } = require('./ely-pilot');
const { liveBot } = require('./observers');
const { commandHandler } = require('./ely-commands');
const { supplies, orbit } = require('./ely-flight');
function createEly({ manager, members, ops: db, cfg, saveConfig }) {
  const defaults = { area: [-8000, -8000, 8000, 8000], altitude: 500, world: 'survival', auto: true };
  const config = { ...defaults, ...db.read('patrol', {}) };
  const rules = cfg.ely || {},
    group = members.deathGroup;
  const records = new Map(),
    maps = new Map(),
    tracking = radar(db, group, rules);
  const server = cfg.server.id || cfg.server.host + ':' + cfg.server.port;
  const key = (i) => 'pilot:' + server + ':' + i.name;
  const list = () => manager.list.filter((i) => i.cfg.ely);
  function targets() {
    return db
      .all('SELECT player,owner FROM targets')
      .filter((r) => members.account(r.owner) || r.owner === 'admin');
  }
  function unit(i) {
    if (!records.has(i)) {
      const record = db.read(key(i), {});
      records.set(i, {
        name: i.name,
        mode: 'stop',
        allow: [],
        tpa: false,
        air: false,
        ...record,
        phase: 'IDLE',
        seen: [],
      });
    }
    return records.get(i);
  }
  function save(d) {
    const { mode, allow, tpa, air, home, needsHome, reason, pending, preferred, altitude, world, phase } = d;
    db.put(key(d), {
      mode,
      allow,
      tpa,
      air,
      home,
      needsHome,
      reason,
      pending,
      preferred,
      altitude,
      world,
      phase,
    });
  }
  const control = pilot({ rules, db, group, radar: tracking, save, config });
  function area(world) {
    const id = JSON.stringify([server, world, cfg.server.worlds?.[world]?.revision || 0, config.area]);
    if (!maps.has(id)) maps.set(id, new Patrol(db, id, config.area));
    return maps.get(id);
  }
  function detach(s) {
    const d = unit(s.inst);
    if (d.session !== s) return;
    d.session = null;
    d.seen = [];
    d.focus = null;
    tracking.release(d.name);
    for (const m of maps.values()) m.save();
    save(d);
  }
  function enroll(actor, name, on) {
    const i = manager.get(name);
    if (!members.owns(actor, i) || typeof on !== 'boolean') throw Error('Bot tidak tersedia');
    if (i.cfg.temporary) throw Error('Gunakan bot permanen.');
    if (i.wantRun || i.session || i.reconnectTimer) throw Error('Matikan koneksi bot dahulu.');
    if (i.cfg.ely === on) return;
    if (on && list().length >= (cfg.members.maxElyBots || 10)) throw Error('Kuota ElyBot tercapai.');
    i.cfg.ely = on;
    try {
      saveConfig();
    } catch (e) {
      i.cfg.ely = !on;
      throw e;
    }
    records.delete(i);
    db.run('DELETE FROM settings WHERE key=?', key(i));
    db.audit(actor.id || 'admin', (on ? 'Gabung ' : 'Lepas ') + name);
  }
  function select(name) {
    const bots = list().filter((i) => !name || i.name.toLowerCase() === name.toLowerCase());
    if (!bots.length) throw Error('ElyBot tidak tersedia. Hubungkan lewat Utility.');
    return bots;
  }
  let offlineSince = null,
    waiting = false,
    lastPlan = 0,
    lastScan = 0,
    lastTargets = [],
    nextTargetCheck = 0;
  function plan(now, bots) {
    const selected = [...new Set(targets().map((t) => t.player.toLowerCase()))];
    lastTargets = selected;
    const statuses = selected.map((n) => manager.observers.status(n, now));
    const directlyVisible = bots.some(
      (i) =>
        liveBot(i, now) &&
        unit(i).seen?.some((p) => now - p.ts < 2000 && selected.includes(p.player.toLowerCase())),
    );
    const allOff = statuses.every((state) => state === 'offline');
    if (!config.auto || directlyVisible || statuses.includes('online')) {
      waiting = false;
      offlineSince = null;
    } else if (allOff) {
      offlineSince ??= now;
      if (now - offlineSince >= 30000) waiting = true;
    } else offlineSince = null;
    const active = bots.filter((i) => unit(i).mode === 'run');
    for (const [i, bot] of active.entries()) {
      const d = unit(bot),
        world = d.preferred || config.world;
      d.world =
        world === 'both'
          ? active.length === 1
            ? d.world === 'resource'
              ? 'resource'
              : 'survival'
            : i % 2
              ? 'resource'
              : 'survival'
          : world;
    }
    for (const world of ['survival', 'resource']) {
      const workers = active.filter((i) => unit(i).world === world);
      if (!workers.length) continue;
      const m = area(world);
      if (m.n === m.box.total) {
        m.reset(now);
        if (active.length === 1 && (unit(active[0]).preferred || config.world) === 'both') {
          const d = unit(active[0]);
          d.world = world === 'survival' ? 'resource' : 'survival';
          save(d);
          continue;
        }
      }
      const available = workers.filter((i) => {
        const d = unit(i);
        return (
          !d.pending && !d.busy && d.phase !== 'ORBIT' && liveBot(i, now) && i.session.worldName === world
        );
      });
      const roster = available.filter((i) => !i.session.emergencyStop);
      // After one worker finishes its strip, repartition all outstanding strips.
      // Leaving it in the pool avoids idle flights across the whole map.
      if (roster.some((i) => unit(i).finished) && m.n < m.box.total) {
        m.roster = null;
        for (const i of roster) unit(i).finished = false;
      }
      const radius = Math.min(
        6,
        ...roster.map((i) => {
          const d = unit(i),
            bot = i.session.bot,
            p = bot.entity.position;
          const max = i.effectiveViewDistance();
          if (bot.elyColumn && bot.elyColumn(Math.floor(p.x / 16), Math.floor(p.z / 16))) {
            const x = Math.floor(p.x / 16),
              z = Math.floor(p.z / 16);
            let reach = 0;
            while (reach < max && bot.elyColumn(x + reach + 1, z) && bot.elyColumn(x - reach - 1, z)) reach++;
            d.ranges = [...(d.ranges || []).slice(-7), reach];
            if (d.ranges.length === 8)
              d.measured = Math.max(1, Math.min(d.measured ?? max, Math.max(...d.ranges)));
          }
          return Math.min(max, d.measured ?? max);
        }),
      );
      m.assign(roster.map((i) => i.name).sort(), radius);
    }
  }
  function tick(now = Date.now()) {
    const bots = list();
    if (!bots.length) return;
    if (now - lastPlan >= 1000 || now >= nextTargetCheck) {
      plan(now, bots);
      lastPlan = now;
      nextTargetCheck = now + 1000;
    }
    const scan = now - lastScan >= 500;
    if (scan) lastScan = now;
    for (const i of bots) {
      const d = unit(i),
        s = i.session,
        b = liveBot(i, now);
      if (!s || s.dead || d.session !== s) continue;
      if (!b) {
        if (s.bot?.entity && !s.bot.entity.onGround && s.bot.entity.velocity?.y < 0) control.glide(s, d, now);
        if (s.packetAt && now - s.packetAt > 60000) i.onSessionEnd(s, 'Waktu koneksi ElyBot habis', {});
        continue;
      }
      try {
        const correct = s.worldName === d.world && ['survival', 'resource'].includes(s.worldName);
        const m = correct ? area(d.world) : null;
        if (d.epoch !== s.worldEpoch) {
          d.epoch = s.worldEpoch;
          d.siteAt = 0;
          d.measured = null;
          d.ranges = [];
          d.seen = [];
          d.focus = null;
          d.site = null;
          tracking.release(d.name);
        }
        let goal,
          focus = d.focus;
        if (correct && d.mode === 'run' && !d.pending && !waiting) {
          if (scan && !d.busy) {
            focus = tracking.observe(s, d, lastTargets, now);
            if (
              ['PATROL', 'ORBIT'].includes(d.phase) &&
              b.entity.elytraFlying &&
              Math.abs(b.entity.position.y - (d.altitude ?? config.altitude)) < 24
            )
              m.scan(b, Math.min(i.effectiveViewDistance(), 6), now);
          }
          if (!focus && m.work.has(d.name)) goal = m.waypoint(d.name, b.entity.position);
          if (!goal && !focus) {
            if (m.work.has(d.name)) d.finished = true;
            if (b.entity.elytraFlying) goal = orbit(b.entity.position, d.goal || b.entity.position, 32);
          }
        } else {
          focus = null;
          d.seen = [];
        }
        if (
          config.auto &&
          d.mode === 'run' &&
          !d.busy &&
          !d.pending &&
          !waiting &&
          b.entity.onGround &&
          d.phase !== 'STANDBY' &&
          !lastTargets.some(
            (t) =>
              manager.observers.status(t, now) === 'online' ||
              d.seen.some((e) => e.player.toLowerCase() === t && now - e.ts < 2000),
          )
        ) {
          control.phase(d, 'WAIT_TARGET');
          continue;
        }
        const hold =
          d.mode === 'run' &&
          config.auto &&
          (waiting ||
            (d.phase === 'STANDBY' &&
              !lastTargets.some((t) => manager.observers.status(t, now) === 'online')));
        control.step(s, d, now, goal, focus, hold);
      } catch (err) {
        d.pending = 'danger';
        d.reason = 'Galat kontrol penerbangan';
        if (!d.errorAt || now - d.errorAt > 30000) {
          console.error('[ely]', i.name, err.name, err.stack?.split('\n')[1]);
          d.errorAt = now;
        }
      }
    }
  }
  function change(actor, name, mode) {
    const bots = select(name);
    for (const i of bots) {
      const d = unit(i);
      if ((d.busy || (d.phase === 'LANDING' && d.pending === 'stop')) && mode !== 'stop')
        throw Error(i.name + ' sedang menyelesaikan operasi.');
      if (mode === 'run' && (i.state === 'banned' || i.cfg.auth === 'disabled'))
        throw Error('Akun tidak tersedia.');
    }
    for (const i of bots) {
      const d = unit(i);
      d.mode = ['refill', 'run'].includes(mode) ? 'run' : mode;
      d.pending = mode === 'refill' ? 'refill' : null;
      d.reason = '';
      d.finished = false;
      d.jumps = 0;
      d.lastMove = null;
      d.blockedAt = 0;
      if (mode === 'run') control.phase(d, 'RECOVER');
      if (!i.session && ['stop', 'pause', 'land'].includes(mode)) i.stop();
      save(d);
      if (!i.wantRun && ['run', 'standby'].includes(d.mode)) {
        i.attempts = 0;
        i.start(bots.indexOf(i) * 10000);
      }
    }
    nextTargetCheck = 0;
  }
  function halt(i, reason) {
    const d = unit(i);
    d.mode = 'stop';
    d.reason = reason;
    d.pending = null;
    save(d);
    db.queue('halt:' + i.name, group(), i.name + ' · ' + reason, {}, 900000);
  }
  function configure(patch) {
    const next = { ...config, ...patch };
    bounds(next.area);
    if (
      !Number.isSafeInteger(next.altitude) ||
      next.altitude < 1 ||
      !['both', 'resource', 'survival'].includes(next.world) ||
      typeof next.auto !== 'boolean'
    )
      throw Error('Konfigurasi patroli tidak valid');
    db.put('patrol', next);
    for (const m of maps.values()) m.save();
    maps.clear();
    Object.assign(config, next);
    nextTargetCheck = 0;
    for (const i of list()) {
      const d = unit(i);
      d.finished = false;
      if (Object.hasOwn(patch, 'world')) d.preferred = null;
      if (Object.hasOwn(patch, 'altitude')) d.altitude = null;
      save(d);
    }
  }
  function history(player, page = 1) {
    const offset = Math.min(1000000, Math.max(0, Math.floor(Number(page) || 1) - 1) * 10);
    return player
      ? db.all('SELECT * FROM observations WHERE player=? ORDER BY ts DESC LIMIT 10 OFFSET ?', player, offset)
      : db.all('SELECT * FROM observations ORDER BY id DESC LIMIT 10 OFFSET ?', offset);
  }
  function snapshot(actor, page = 1, map = false) {
    const all = targets(),
      mine = actor.id || 'admin';
    const bots = list().map((i) => {
      const d = unit(i),
        s = i.session,
        b = liveBot(i);
      const route = d.world ? area(d.world).work.get(i.name) : null;
      return {
        name: i.name,
        mode: d.mode,
        phase: b ? d.phase : i.state,
        world: s?.worldName || 'unknown',
        destination: d.world,
        position: b?.entity.position && {
          x: b.entity.position.x,
          y: b.entity.position.y,
          z: b.entity.position.z,
        },
        altitude: d.altitude ?? config.altitude,
        view: i.effectiveViewDistance(),
        radius: d.measured ?? i.effectiveViewDistance(),
        goal: b ? d.goal : null,
        reason: d.reason,
        supply: b?.inventory ? supplies(b) : null,
        focus: b ? d.focus : null,
        seen: b ? d.seen : [],
        route: route && {
          lane: route.lane + 1,
          total: route.slots.length,
          left: route.left,
          right: route.right,
        },
        tpa: d.tpa,
        air: d.air,
        allow: d.allow,
        preferred: d.preferred,
      };
    });
    const worlds = [
      ...new Set([
        ...(config.world === 'both' ? ['survival', 'resource'] : [config.world]),
        ...bots.map((b) => b.destination).filter(Boolean),
      ]),
    ];
    const checks = [];
    for (const world of [...worlds, 'spawn']) {
      const rule = cfg.server.worlds?.[world];
      if (!rule?.ids?.length && !rule?.confirmation) checks.push('Identitas ' + world);
    }
    if (!rules.homeSuccess) checks.push('Pesan sukses /sethome');
    if (!rules.vaultTitle) checks.push('Judul vault');
    if (!rules.tpaRequest || !rules.accept) checks.push('Pola TPA');
    if (!group()) checks.push('Grup notifikasi');
    return {
      config,
      waiting,
      bots,
      checks,
      worlds: Object.fromEntries(worlds.map((w) => [w, area(w).report(map)])),
      targets: [...new Set(all.map((t) => t.player))].map((player) => ({
        player,
        mine: all.some((t) => t.player === player && t.owner === mine),
        state: manager.observers.status(player),
      })),
      history: history(null, page),
      logs: db.all(
        'SELECT ts,action FROM audit WHERE action NOT LIKE ? ORDER BY id DESC LIMIT 15',
        'notify %',
      ),
      accounts: members
        .list(actor)
        .map((i) => ({ name: i.name, ely: i.cfg.ely, connected: !!(i.session || i.wantRun) })),
    };
  }
  const command = commandHandler({
    db,
    unit,
    list,
    select,
    change,
    configure,
    snapshot,
    history,
    config,
    group,
    manager,
    members,
    save,
    refresh: () => {
      nextTargetCheck = 0;
    },
  });
  return {
    halt,
    bind: (s) => control.bind(s, unit(s.inst)),
    detach,
    unit,
    snapshot,
    tick,
    command,
    enroll,
    area,
    resumeOnBoot: (i) => ['run', 'standby'].includes(unit(i).mode),
    saveAll: () => {
      for (const m of maps.values()) m.save();
    },
    save,
  };
}
module.exports = { createEly };
