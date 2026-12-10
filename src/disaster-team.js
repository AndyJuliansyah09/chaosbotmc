'use strict';

const fs = require('node:fs');
const path = require('node:path');

const file = path.join(__dirname, '..', 'data', 'disaster-team.json');
const date = new Intl.DateTimeFormat('sv-SE', { timeZone:'Asia/Jakarta' });
const memberName = /^\.?[A-Za-z0-9_]{1,16}$/;

function parseDisasterMembers(text) {
  const match = /^\s*Anggota:\s*([^\r\n]+)$/m.exec(text);
  if (!match) return null;
  const names = match[1].split(',').map(name => name.trim());
  return names.length && names.every(name => memberName.test(name)) ? names : null;
}

function createDisasterPresence(saved = {}, savedActivity = {}) {
  const current = new Map();
  const totals = new Map(Object.entries(saved));
  const activity = new Map(Object.entries(savedActivity));
  function memberActivity(key) {
    if (!activity.has(key)) activity.set(key, { lastSeen:null, events:[] });
    return activity.get(key);
  }

  function record(key, type, ts) {
    const { events } = memberActivity(key);
    events.unshift({ type, ts });
    if (events.length > 100) events.pop();
  }
  let observedAt = null;
  let observing = false;

  function sample(members, players, monitoring, now) {
    const sameWindow = observing && monitoring && observedAt !== null && now >= observedAt && now - observedAt <= 12000;
    const online = new Set(players.map(name => name.toLowerCase()));
    const active = new Set(members.map(name => name.toLowerCase()));
    const day = date.format(now);
    const midnight = Date.parse(day + 'T00:00:00+07:00');
    const oldest = date.format(midnight - 6 * 86400000);
    for (const key of totals.keys()) if (!active.has(key)) totals.delete(key);
    for (const key of activity.keys()) if (!active.has(key)) activity.delete(key);
    for (const key of current.keys()) if (!active.has(key)) current.delete(key);
    for (const key of active) {
      if (current.has(key) && !sameWindow) record(key, 'paused', observedAt);
      if (!monitoring || !online.has(key)) {
        if (sameWindow && current.has(key)) record(key, 'left', now);
        current.delete(key);
        continue;
      }
      const log = memberActivity(key);
      log.lastSeen = now;
      if (sameWindow && current.has(key)) {
        const days = totals.get(key) || {};
        const before = Math.max(0, midnight - observedAt);
        if (before) {
          const previousDay = date.format(observedAt);
          days[previousDay] = (days[previousDay] || 0) + before;
        }
        days[day] = (days[day] || 0) + now - Math.max(observedAt, midnight);
        for (const old of Object.keys(days)) if (old < oldest) delete days[old];
        totals.set(key, days);
      } else {
        record(key, sameWindow ? 'joined' : 'observed', now);
        current.set(key, now);
      }
    }
    observedAt = now;
    observing = monitoring;
  }

  function roster(members) {
    const now = observedAt ?? Date.now();
    const day = date.format(now);
    const midnight = Date.parse(day + 'T00:00:00+07:00');
    const week = Array.from({ length:7 }, (_, index) => date.format(midnight - index * 86400000));
    return members.map(name => {
      const key = name.toLowerCase();
      const days = totals.get(key) || {};
      const status = !observing ? 'unknown' : current.has(key) ? 'online' : 'offline';
      const daySeconds = Math.floor((days[day] || 0) / 1000);
      const daily = week.map(date => ({ date, seconds:Math.floor((days[date] || 0) / 1000) }));
      const weekSeconds = Math.floor(week.reduce((sum, date) => sum + (days[date] || 0), 0) / 1000);
      const uptimeSeconds = status === 'online' ? Math.floor((now - current.get(key)) / 1000) : null;
      const log = activity.get(key);
      return { name, status, daySeconds, weekSeconds, uptimeSeconds, daily,
        lastSeen:log?.lastSeen ?? null, events:log?.events ?? [] };
    });
  }

  return { sample, roster, totals:() => Object.fromEntries(totals), activity:() => Object.fromEntries(activity) };
}

function createDisasterTeam(hub) {
  let state = { members:[] };
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Array.isArray(saved.members) && saved.members.every(name => memberName.test(name))) state = saved;
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.error('[Disaster] Cache tim tidak terbaca:', error.message);
      return { check() {}, sample() {}, includes:() => false, roster:() => [] };
    }
  }

  function save(next) {
    fs.mkdirSync(path.dirname(file), { recursive:true });
    fs.writeFileSync(file + '.tmp', JSON.stringify(next));
    fs.renameSync(file + '.tmp', file);
    state = next;
  }

  const presence = createDisasterPresence(state.playtime, state.activity);
  let lastSaved = Date.now();
  function savePlaytime() {
    save({ ...state, playtime:presence.totals(), activity:presence.activity() });
    lastSaved = Date.now();
  }

  function sample(players, monitoring, now) {
    presence.sample(state.members, players, monitoring, now);
    if (!state.members.length || now - lastSaved < 60000) return;
    try { savePlaytime(); }
    catch (error) {
      lastSaved = now;
      console.error('[Disaster] Gagal menyimpan waktu bermain:', error.message);
    }
  }

  process.once('exit', () => {
    if (!state.members.length) return;
    try { savePlaytime(); }
    catch (error) { console.error('[Disaster] Gagal menyimpan waktu bermain:', error.message); }
  });

  function check(instance, bot) {
    const day = date.format(new Date());
    if (state.attemptDay === day || !bot) return;
    try {
      // Reserve the day before sending, including if the bot disconnects or the process restarts.
      save({ ...state, attemptDay:day, attemptAt:Date.now() });
    } catch (error) {
      console.error('[Disaster] Gagal mencatat kuota:', error.message);
      return;
    }
    let header = false;
    const finish = () => { clearTimeout(timeout); hub.off('event', receive); };
    function receive(event) {
      if (event.type !== 'chat' || event.bot !== instance.name || instance.session?.bot !== bot) return;
      if (/^\s*Disaster\s+\[[^\r\n\]]+\]\s*$/mi.test(event.text)) header = true;
      if (!header) return;
      const members = parseDisasterMembers(event.text);
      if (!members) return;
      finish();
      try { save({ ...state, members, updatedAt:Date.now() }); }
      catch (error) { console.error('[Disaster] Gagal menyimpan anggota:', error.message); }
    }
    const timeout = setTimeout(finish, 8000);
    timeout.unref();
    hub.on('event', receive);
    try { bot.chat('/k info disaster'); }
    catch (error) {
      finish();
      console.error('[Disaster] Permintaan gagal:', error.message);
    }
  }

  const includes = name => state.members.some(member => member.toLowerCase() === name?.toLowerCase());
  return { check, sample, includes, roster:() => presence.roster(state.members) };
}

module.exports = { createDisasterTeam, createDisasterPresence, parseDisasterMembers };
