'use strict';
const flight = require('./ely-flight');
const { formatMinecraftChat } = require('./minecraft-chat');
const { validName } = require('./observers');
const { pauseReason } = require('./automation');

function acceptTPA(s, d, rules, component, pos, sender, now) {
  const b = s.bot,
    template = rules.tpaRequest;
  if (
    !template?.includes('{player}') ||
    !rules.accept?.includes('{player}') ||
    pos !== 'system' ||
    sender ||
    !d.tpa ||
    s.dead ||
    !s.booted ||
    d.busy ||
    d.pending ||
    b.health <= 4 ||
    pauseReason(s) ||
    b.currentWindow ||
    b.inventory.selectedItem ||
    !b.entity ||
    s.changingWorld ||
    !['PATROL', 'ORBIT', 'IDLE', 'STANDBY', 'PAUSE'].includes(d.phase)
  )
    return false;
  if (!b.entity.onGround && (!d.air || !b.entity.elytraFlying || flight.supplies(b).rockets <= 32))
    return false;
  if (!component || (component.timestamp && Math.abs(now - Number(component.timestamp)) > 15000))
    return false;
  const body = (component.unsigned || component).json;
  if (/^chat\./.test(body?.translate)) return false;
  const msg = formatMinecraftChat(body, b.registry.language).text.trim();
  const [before, after] = template.split('{player}');
  if ((!before && !after) || !msg.startsWith(before) || !msg.endsWith(after)) return false;
  const player = msg.slice(before.length, msg.length - after.length);
  if (!validName(player) || !d.allow.includes(player.toLowerCase()) || now - (d.lastTpa || 0) < 30000)
    return false;
  if (rules.tpaHere && rules.tpaHere.replace('{player}', player) === msg) return false;
  d.lastTpa = now;
  b.chat(rules.accept.replace('{player}', player));
  return true;
}

function pilot(ctx) {
  const { rules, db, group, radar, save, config } = ctx;
  const required = (b, d) => Math.max(20, flight.reserve(b, d.altitude ?? config.altitude) + 5);
  function phase(d, value) {
    if (d.phase === value) return;
    d.phase = value;
    d.changed = Date.now();
    db.audit('bot:' + d.name, value);
    save(d);
  }
  function alert(d, msg) {
    db.queue('ely:' + d.name + ':' + msg, group(), '🪽 ' + d.name + ' · ' + msg, {}, 900000);
  }
  function fail(d, msg) {
    d.reason = msg;
    d.mode = 'stop';
    d.pending = null;
    phase(d, 'SAFE_STOP');
    save(d);
    alert(d, msg);
  }
  function task(s, d, work) {
    if (d.busy) return;
    const active = () => !s.dead && s.inst.session === s && d.session === s;
    d.busy = true;
    Promise.resolve()
      .then(work)
      .catch((e) => {
        if (active())
          fail(
            d,
            /^[\p{L} ]+$/u.test(e.message)
              ? e.message
              : 'Operasi ElyBot gagal. Periksa inventory dan lokasi.',
          );
      })
      .finally(() => {
        if (active()) d.busy = false;
      });
  }
  function glide(s, d, now) {
    const b = s.bot,
      e = b?.entity;
    if (
      !e ||
      e.velocity?.y >= 0 ||
      e.onGround ||
      e.elytraFlying ||
      e.isInWater ||
      !b.inventory ||
      b.health <= 0 ||
      now - (d.glideAt || 0) < 450
    )
      return;
    d.glideAt = now;
    if (flight.supplies(b).wings > 0) b.elytraFly().catch(() => {});
  }
  function bind(s, d) {
    if (d.session && d.session !== s) radar.release(d.name);
    d.session = s;
    d.busy = false;
    d.seen = [];
    d.focus = null;
    d.site = null;
    d.siteAt = 0;
    d.jumps = 0;
    d.stuckAt = 0;
    d.lastMove = null;
    const b = s.bot;
    b.on('physicsTick', () => {
      if (
        !s.dead &&
        (!s.booted || d.phase === 'TAKEOFF' || d.phase === 'RECOVER') &&
        b.entity?.velocity?.y < 0
      )
        glide(s, d, Date.now());
    });
    b.on('message', (c, p, sender) => {
      if (s.inst.session === s) acceptTPA(s, d, rules, c, p, sender, Date.now());
    });
    b.on('death', () => {
      if (!s.dead) fail(d, 'Bot mati, periksa perlengkapan');
    });
    phase(d, 'RECOVER');
  }
  async function onGround(s, d, reason) {
    const b = s.bot;
    b.clearControlStates();
    if (reason === 'stop' || reason === 'pause' || reason === 'land') {
      d.mode = reason === 'pause' ? 'pause' : 'stop';
      d.pending = null;
      phase(d, reason === 'pause' ? 'PAUSE' : 'IDLE');
      save(d);
      return;
    }
    if (reason === 'danger') return fail(d, 'Penerbangan dihentikan untuk keselamatan');
    if (reason === 'switch') {
      phase(d, 'TRANSFER');
      await flight.teleport(s, s.inst.server.worlds?.[d.world]?.command, d.world);
      d.pending = null;
      phase(d, 'PREFLIGHT');
      return;
    }
    if (!['survival', 'resource'].includes(s.worldName))
      return fail(d, 'World pendaratan belum terverifikasi');
    phase(d, 'SET_HOME');
    const home = await flight.setHome(s, rules);
    if (s.dead || s.inst.session !== s) return;
    d.home = home;
    save(d);
    if (d.mode === 'stop') return;
    if (reason === 'refill') {
      let problem;
      try {
        if (flight.supplies(b).rockets < 64) {
          phase(d, 'REFILL');
          await flight.refill(s, rules);
        }
        if (s.dead || s.inst.session !== s || d.mode === 'stop') return;
        phase(d, 'EQUIP');
        await flight.equip(s, required(b, d));
      } catch (e) {
        problem = e;
      }
      if (s.dead || s.inst.session !== s || d.mode === 'stop') return;
      if (!problem) {
        d.pending = null;
        d.needsHome = false;
        phase(d, 'PREFLIGHT');
        return;
      }
      if (flight.supplies(b).wings > required(b, d)) throw problem;
      d.reason = 'Elytra atau firework tidak mencukupi';
      alert(d, d.reason);
      d.mode = 'stop';
      save(d);
    }
    if (d.mode === 'stop' && reason !== 'refill') return;
    phase(d, 'SPAWN');
    d.needsHome = true;
    save(d);
    await flight.teleport(s, rules.spawn || '/spawn', 'spawn');
    if (s.dead || s.inst.session !== s) return;
    d.pending = null;
    if (reason === 'refill') phase(d, 'SAFE_STOP');
    else {
      phase(d, 'STANDBY');
      alert(d, 'Standby di spawn · checkpoint tersimpan');
    }
  }
  function land(s, d, now) {
    const b = s.bot,
      e = b.entity,
      p = e.position;
    radar.release(d.name);
    d.focus = null;
    if (e.onGround) {
      if (!d.groundAt) d.groundAt = now;
      if (now - d.groundAt >= 600) {
        const reason = d.pending;
        task(s, d, () => onGround(s, d, reason));
      }
      return;
    }
    d.groundAt = 0;
    phase(d, 'LANDING');
    glide(s, d, now);
    if (!d.siteAt || now - d.siteAt > (d.site ? 4000 : 1000)) {
      d.site = flight.landingSite(b);
      d.siteAt = now;
    }
    if (!d.site) {
      if (now - d.changed > 15000) alert(d, 'Belum ada permukaan aman untuk mendarat');
      flight.steer(b, flight.orbit(p, d.lastSafe || p, 22), p.y - 4, true);
      return;
    }
    const dy = p.y - d.site.y;
    const dest = dy > 12 ? flight.orbit(p, d.site, Math.min(40, dy * 0.65)) : d.site;
    flight.steer(b, dest, d.site.y + (dy < 4 ? 3 : 0), true);
    if (now - d.changed > 180000) alert(d, 'Pendaratan melebihi tiga menit');
  }
  function step(s, d, now, goal, focus, offline) {
    const b = s.bot,
      e = b.entity,
      p = e.position;
    if (s.dead || s.inst.session !== s) return;
    if (d.busy || !b.inventory || !b.game || b.health <= 0) return;
    if (e.onGround && d.phase !== 'TAKEOFF') d.lastSafe = { x: p.x, y: p.y, z: p.z };
    if (d.phase === 'SAFE_STOP' && e.onGround && d.mode === 'stop') return;
    if (d.mode === 'stop' || d.mode === 'pause' || d.mode === 'land') {
      if (
        e.onGround &&
        ((d.phase === 'IDLE' && d.mode === 'stop') || (d.phase === 'PAUSE' && d.mode === 'pause'))
      )
        return;
      d.pending = d.mode;
    }
    if ((d.mode === 'standby' || offline) && !['danger', 'refill'].includes(d.pending)) {
      if (s.worldName === 'spawn' && e.onGround) {
        d.pending = null;
        phase(d, 'STANDBY');
        return;
      }
      d.pending = 'standby';
    }
    if (d.pending === 'standby' && d.mode === 'run' && !offline) d.pending = null;
    if (
      d.mode === 'run' &&
      d.needsHome &&
      d.home &&
      s.worldName === d.home.world &&
      e.onGround &&
      Math.hypot(p.x - d.home.x, p.z - d.home.z) < 8
    ) {
      d.needsHome = false;
      save(d);
    }
    if (!d.pending && d.needsHome && e.onGround && !d.home) {
      return fail(d, 'Lokasi home belum diketahui');
    }
    if (
      !d.pending &&
      d.needsHome &&
      d.home &&
      e.onGround &&
      ['survival', 'resource', 'spawn'].includes(s.worldName)
    ) {
      return task(s, d, async () => {
        phase(d, 'RETURN');
        await flight.teleport(s, rules.home || '/home elybot', d.home.world, d.home);
        if (s.dead || s.inst.session !== s) return;
        d.needsHome = false;
        phase(d, 'PREFLIGHT');
        save(d);
        alert(d, 'Target online · kembali ke lokasi patroli');
      });
    }
    if (!d.pending && s.worldName !== d.world) {
      if (s.worldName === 'unknown' && e.onGround) {
        phase(d, 'WAIT_WORLD');
        return;
      }
      if (!s.inst.server.worlds?.[d.world]?.command) {
        if (e.onGround) {
          phase(d, 'WAIT_WORLD');
          return;
        }
        d.pending = 'danger';
      } else d.pending = 'switch';
    }
    const supply = flight.supplies(b);
    d.supply = supply;
    if ((pauseReason(s) || b.health <= Math.max(4, s.automation?.emergency || 0)) && !e.onGround)
      d.pending = 'danger';
    if (d.pending) return land(s, d, now);
    if (pauseReason(s) || b.health <= 4) {
      phase(d, 'PAUSE');
      return;
    }
    if (b.currentWindow || b.inventory.selectedItem) {
      if (e.onGround) {
        phase(d, 'WAIT_INVENTORY');
        return;
      }
      d.pending = 'danger';
      return land(s, d, now);
    }
    if (e.onGround) {
      if (!goal && !focus) {
        phase(d, 'WAIT_ROUTE');
        return;
      }
      if (d.phase === 'TAKEOFF' && now - d.jumpAt < 1800) return;
      if (d.jumps >= 3) return fail(d, 'Lepas landas gagal');
      if (required(b, d) >= 100)
        return fail(d, 'Durability tidak cukup untuk turun aman dari ketinggian ini');
      if (supply.rockets < 64 || (supply.wings <= required(b, d) && !flight.usableSpare(b, required(b, d)))) {
        d.pending = 'refill';
        return land(s, d, now);
      }
      if (supply.wings <= required(b, d) || !flight.rocket(b.heldItem))
        return task(s, d, async () => {
          phase(d, 'EQUIP');
          await flight.equip(s, required(b, d));
          phase(d, 'PREFLIGHT');
        });
      for (let i = 1; i < 6; i++) {
        const block = b.blockAt(p.offset(0, i, 0), false);
        if (!block || block.boundingBox !== 'empty') {
          phase(d, 'WAIT_CLEAR');
          return;
        }
      }
      const dest = goal || focus;
      const yaw = Math.atan2(p.x - dest.x, p.z - dest.z);
      if (!flight.clear(b, yaw, 0.6, 14)) {
        phase(d, 'WAIT_CLEAR');
        return;
      }
      d.jumps++;
      d.jumpAt = now;
      phase(d, 'TAKEOFF');
      b.look(yaw, 0.6, true).catch(() => {});
      b.setControlState('jump', true);
      setTimeout(() => {
        if (!s.dead) b.setControlState('jump', false);
      }, 180);
      return;
    }
    if (!e.elytraFlying) {
      glide(s, d, now);
      if (now - (d.jumpAt || d.changed) > 4000) {
        phase(d, 'RECOVER');
        alert(d, 'Periksa penerbangan Elytra');
      }
      return;
    }
    d.jumps = 0;
    if (supply.rockets <= 32 || supply.wings <= supply.reserve) {
      d.pending = 'refill';
      return land(s, d, now);
    }
    if (!flight.rocket(b.heldItem)) {
      const item = b.inventory.items().find(flight.rocket);
      if (!item) {
        d.pending = 'refill';
        return land(s, d, now);
      }
      return task(s, d, async () => {
        await flight.limit(b.equip(item, 'hand'), 2000);
        if (!flight.rocket(b.heldItem)) throw Error('Firework gagal dipasang');
      });
    }
    if (!d.lastMove || p.distanceTo(d.lastMove) > 3) {
      d.stuckAt = now;
      d.lastMove = p.clone();
    }
    if (now - d.stuckAt > 12000) {
      d.pending = 'danger';
      return land(s, d, now);
    }
    const height = d.altitude ?? config.altitude;
    if (focus) {
      d.focus = focus;
      phase(d, 'ORBIT');
      goal = flight.orbit(p, focus);
    } else {
      d.focus = null;
      radar.release(d.name);
      phase(d, p.y < height - 15 ? 'CLIMB' : 'PATROL');
    }
    if (!goal) {
      d.pending = 'pause';
      return land(s, d, now);
    }
    const [x0, z0, x1, z1] = config.area;
    goal = { x: Math.min(x1, Math.max(x0, goal.x)), z: Math.min(z1, Math.max(z0, goal.z)) };
    d.goal = goal;
    const direction = flight.steer(b, goal, height);
    if (!direction.safe) {
      d.blockedAt ||= now;
      if (now - d.blockedAt > 10000) d.pending = 'danger';
    } else d.blockedAt = 0;
    if (direction.boost && now - (d.boostAt || 0) > 1800) {
      d.boostAt = now;
      b.activateItem();
    }
  }
  return { bind, step, phase, glide, fail };
}
module.exports = { pilot, acceptTPA };
