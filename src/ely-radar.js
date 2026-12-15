'use strict';
const { PNG } = require('pngjs');
const { validName, wib } = require('./observers');
const { surface } = require('./ely-flight');
const { chunk, column } = require('./patrol');
const pos = (p) => [p.x, p.y, p.z].map(Math.floor).join(' / ');
function snapshot(bot, target) {
  const p = target.position;
  if (!column(bot, chunk(p.x), chunk(p.z))) return;
  const png = new PNG({ width: 126, height: 126 });
  // 21x21 top-down samples. Unknown terrain remains transparent.
  let known = 0;
  for (let j = 0; j < 21; j++)
    for (let i = 0; i < 21; i++) {
      const y = surface(bot, Math.floor(p.x) + (i - 10) * 3, Math.floor(p.z) + (j - 10) * 3);
      if (y == null) continue;
      known++;
      const c = Math.max(50, Math.min(195, 90 + y / 2));
      for (let py = 0; py < 6; py++)
        for (let px = 0; px < 6; px++) {
          const offset = ((j * 6 + py) * 126 + i * 6 + px) * 4;
          png.data.set(i === 10 && j === 10 ? [255, 60, 30, 255] : [c * 0.58, c, c * 0.8, 255], offset);
        }
    }
  if (known < 20) return;
  return { mimetype: 'image/png', filename: 'radar.png', data: PNG.sync.write(png).toString('base64') };
}
function radar(db, group, rules) {
  const cached = new Map(),
    locks = new Map();
  function release(name) {
    for (const [k, v] of locks) if (v.name === name) locks.delete(k);
  }
  function observe(s, d, targets, now) {
    const b = s.bot,
      world = s.worldName,
      name = s.inst.name;
    const seen = [];
    let focus;
    for (const e of Object.values(b.entities || {})) {
      if (
        !e ||
        (b.elyFresh && !b.elyFresh(e)) ||
        e === b.entity ||
        e.isValid === false ||
        e.type !== 'player' ||
        !validName(e.username) ||
        !e.position
      )
        continue;
      const p = e.position;
      if (![p.x, p.y, p.z].every(Number.isFinite)) continue;
      const key = e.username.toLowerCase(),
        id = world + '|' + name + '|' + key;
      const uuid = e.uuid || b.players?.[e.username]?.uuid || null;
      const item = {
        player: e.username,
        uuid,
        world,
        bot: name,
        x: Math.floor(p.x),
        y: Math.floor(p.y),
        z: Math.floor(p.z),
        ts: now,
      };
      seen.push(item);
      const prev = cached.get(id);
      if (!prev || now - prev.ts >= 5000 || pos(prev) !== pos(item)) {
        if (prev && now - prev.started < 15000)
          db.run('UPDATE observations SET x=?,y=?,z=?,ts=? WHERE id=?', item.x, item.y, item.z, now, prev.id);
        else
          item.id = db.run(
            'INSERT INTO observations(uuid,player,world,bot,x,y,z,ts) VALUES(?,?,?,?,?,?,?,?)',
            uuid,
            e.username,
            world,
            name,
            item.x,
            item.y,
            item.z,
            now,
          ).lastInsertRowid;
        cached.set(id, { ...item, id: item.id ?? prev?.id, started: item.id ? now : prev.started });
      }
      if (!targets.includes(key)) continue;
      const lock = locks.get(key);
      if (lock && lock.name !== name && lock.until > now) continue;
      const k = 'target:' + key + ':' + world;
      if (group() && !db.get('SELECT 1 FROM outbox WHERE k=? AND ts>?', k, now - 900000)) {
        let file;
        if (rules.snapshot)
          try {
            file = snapshot(b, e);
          } catch {}
        db.queue(
          k,
          group(),
          '🎯 ElyBot · ' +
            e.username +
            ' terlihat\nXYZ ' +
            pos(item) +
            ' · ' +
            world +
            '\n' +
            wib(now) +
            ' · ' +
            name,
          file ? { file } : {},
          900000,
          now,
        );
      }
      if (
        !b.entity.elytraFlying ||
        now < (d.skipOrbitUntil || 0) ||
        (focus && d.focus?.player !== e.username)
      )
        continue;
      focus = item;
    }
    for (const [k, v] of cached) if (now - v.ts > 60000) cached.delete(k);
    if (focus) {
      const key = focus.player.toLowerCase();
      locks.set(key, { name, until: now + 3000 });
    }
    d.seen = seen;
    return focus;
  }
  return { observe, release };
}
module.exports = { radar, snapshot, pos };
