'use strict';
const column = (bot, x, z) => (bot.elyColumn ? bot.elyColumn(x, z) : bot.world.getColumn(x, z));
const chunk = (n) => Math.floor(n / 16);
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
function bounds(area) {
  if (
    !Array.isArray(area) ||
    area.length !== 4 ||
    area.some((n) => !Number.isSafeInteger(n) || Math.abs(n) > 29999984)
  )
    throw Error('Gunakan empat koordinat X/Z bulat.');
  const [x0, z0, x1, z1] = area;
  const left = chunk(x0),
    top = chunk(z0),
    w = chunk(x1) - left + 1,
    h = chunk(z1) - top + 1;
  if (x1 - x0 < 64 || z1 - z0 < 64 || w * h > 8000000)
    throw Error('Lebar dan panjang minimal 64 blok, maksimal 8 juta chunk.');
  return { x0, z0, x1, z1, left, top, w, h, total: w * h };
}
class Patrol {
  constructor(db, key, area) {
    this.db = db;
    this.key = key;
    this.box = bounds(area);
    const row = db.get('SELECT * FROM coverage WHERE area=?', key);
    this.cycle = row?.cycle || 1;
    this.n = row?.n || 0;
    this.started = row?.started || Date.now();
    this.bits = row ? Buffer.from(row.bits) : Buffer.alloc(Math.ceil(this.box.total / 8));
    this.dirty = !row;
    this.lastWrite = 0;
    this.work = new Map();
    this.rebuild();
  }
  rebuild() {
    const { w, h, total } = this.box;
    this.counts = new Uint32Array(w);
    this.grid = new Uint32Array(64 * 64);
    if (this.n) for (let i = 0; i < total; i++) if (this.has(i)) this.index(i % w, Math.floor(i / w));
  }
  index(x, z) {
    this.counts[x]++;
    this.grid[Math.floor((z * 64) / this.box.h) * 64 + Math.floor((x * 64) / this.box.w)]++;
  }
  has(i) {
    return !!(this.bits[i >> 3] & (1 << (i & 7)));
  }
  scan(bot, radius, now = Date.now()) {
    const p = bot.entity.position,
      { left, top, w, h } = this.box;
    const cx = chunk(p.x),
      cz = chunk(p.z);
    if (!column(bot, cx, cz)) return;
    for (let x = Math.max(left, cx - radius); x <= Math.min(left + w - 1, cx + radius); x++)
      for (let z = Math.max(top, cz - radius); z <= Math.min(top + h - 1, cz + radius); z++) {
        const i = (z - top) * w + x - left;
        if (this.has(i) || !column(bot, x, z)) continue;
        this.bits[i >> 3] |= 1 << (i & 7);
        this.index(x - left, z - top);
        this.n++;
        this.dirty = true;
      }
    if (now - this.lastWrite >= 2500) this.save(now);
  }
  save(now = Date.now()) {
    if (!this.dirty) return;
    this.db.run(
      'INSERT OR REPLACE INTO coverage VALUES(?,?,?,?,?)',
      this.key,
      this.cycle,
      this.n,
      this.bits,
      this.started,
    );
    this.lastWrite = now;
    this.dirty = false;
  }
  reset(now = Date.now()) {
    this.db.transaction(() => {
      this.db.run('INSERT OR REPLACE INTO cycles VALUES(?,?,?)', this.key, this.cycle, now);
      this.cycle++;
      this.n = 0;
      this.started = now;
      this.bits.fill(0);
      this.work.clear();
      this.rebuild();
      this.dirty = true;
      this.save(now);
    });
  }
  // Stable strips are recomputed only when the active workers or their usable radius change.
  assign(names, radius) {
    const { w, h } = this.box,
      step = Math.max(1, radius * 2 - 2);
    const key = JSON.stringify([names, step, this.cycle]);
    if (this.roster === key) return;
    this.roster = key;
    this.work.clear();
    const columns = [];
    for (let x = w - 1; x >= 0; x--) if (this.counts[x] < h) columns.push(x);
    const n = Math.min(names.length, columns.length);
    for (let i = 0; i < n; i++) {
      const right = i ? columns[Math.floor((i * columns.length) / n)] : w - 1;
      const left = i + 1 === n ? 0 : columns[Math.floor(((i + 1) * columns.length) / n)] + 1;
      const slots = [];
      for (let end = right; end >= left; end -= step) {
        const start = Math.max(left, end - step + 1);
        slots.push({ start, end, x: Math.ceil((start + end) / 2), up: slots.length % 2 === 0 });
      }
      const saved = this.db.read('route:' + this.key + ':' + names[i]);
      const state = { left, right, slots, lane: 0, phase: 0 };
      if (saved?.key === key && saved.left === left && saved.right === right && saved.lane < slots.length)
        Object.assign(state, { lane: saved.lane, phase: saved.phase });
      this.work.set(names[i], state);
    }
  }
  waypoint(name, p) {
    const a = this.work.get(name);
    if (!a) return;
    const { w, h, left, top, x0, z0, x1, z1 } = this.box;
    const point = (x, z) => ({
      x: clamp((left + x) * 16 + 8, x0 + 4, x1 - 4),
      z: clamp((top + z) * 16 + 8, z0 + 4, z1 - 4),
    });
    const persist = () =>
      this.db.put('route:' + this.key + ':' + name, {
        key: this.roster,
        left: a.left,
        right: a.right,
        lane: a.lane,
        phase: a.phase,
      });
    while (a.lane < a.slots.length) {
      const lane = a.slots[a.lane];
      let full = true;
      for (let x = lane.start; x <= lane.end; x++) if (this.counts[x] < h) full = false;
      if (!full) {
        const dest = point(lane.x, lane.up === !a.phase ? 0 : h - 1);
        if (Math.hypot(dest.x - p.x, dest.z - p.z) > 12) return dest;
        if (!a.phase) {
          a.phase = 1;
          persist();
          continue;
        }
      }
      a.lane++;
      a.phase = 0;
      persist();
    }
    // Revisit holes caused by late columns, unloaded edges or an interrupted run.
    for (let x = a.right; x >= a.left; x--)
      if (this.counts[x] < h) for (let z = 0; z < h; z++) if (!this.has(z * w + x)) return point(x, z);
    return null;
  }
  report(map = false) {
    const { total, w, h } = this.box;
    return {
      cycle: this.cycle,
      scanned: this.n,
      total,
      percent: Math.floor((this.n * 10000) / total) / 100,
      eta: this.n ? Math.ceil(((Date.now() - this.started) * (total - this.n)) / this.n / 1000) : null,
      grid: map
        ? Array.from(this.grid, (n, i) => {
            const x = i % 64,
              z = Math.floor(i / 64);
            const max =
              (Math.ceil(((x + 1) * w) / 64) - Math.ceil((x * w) / 64)) *
              (Math.ceil(((z + 1) * h) / 64) - Math.ceil((z * h) / 64));
            return max ? Math.round((n * 100) / max) : 0;
          })
        : undefined,
    };
  }
}
module.exports = { column, Patrol, bounds, chunk, clamp };
