'use strict';

const { createDisasterTeam } = require('./disaster-team');
const { profileSkin } = require('./skins');
const {liveBot,observerState,validName}=require('./observers');
const monitored=i=>i.server?.observe!==false;

function createServerHome(manager, hub, members, store) {
  const disaster = createDisasterTeam(hub);
  const history = [], logs = [];
  const counts = new Map();
  const watchedTabs = new WeakSet();
  let previousCount = null;
  let latest = { players: [], count: null, ts: null };
  let teamSkins = new Map();
  members.setOnlinePlayers(() => latest.players);

  function sample() {
    const seen = new Set();
    const skins = new Map();
    const ts = Date.now();
    let monitoring = false;
    let teamSource;
    const watched = manager.list.filter(monitored);
    const configured = new Set(watched.map(bot => bot.name));
    for (const name of counts.keys()) if (!configured.has(name)) counts.delete(name);
    for (const instance of watched) {
      const bot = liveBot(instance);
      const players = bot ? Object.keys(bot.players || {}).filter(validName).sort() : null;
      if (players) {
        if (!watchedTabs.has(bot) && typeof bot.on === 'function') {
          watchedTabs.add(bot);
          const refresh = () => sample();
          bot.on('playerJoined', refresh);
          bot.on('playerLeft', refresh);
        }
        monitoring = true;
        if(!instance.cfg?.ely && (instance.server?.id==='gokilcraft'|| /^(play\.|gracia\.)?gokilcraft\.club$/i.test(instance.server?.host)))teamSource ??= [instance, bot];
        for (const name of players) {
          seen.add(name);
          if (disaster.includes(name)) {
            const skin = profileSkin(bot.players[name]);
            if (skin) skins.set(name.toLowerCase(), skin);
          }
        }
      }
      const roster = players?.join(',') ?? null;
      if (roster === (counts.get(instance.name) ?? null)) continue;
      const text = players === null ? 'Pemantauan server terputus.' :
        (counts.get(instance.name) != null ? 'Daftar pemain berubah' : 'Mulai memantau server') +
          ' · ' + players.length + ' pemain terpantau.';
      counts.set(instance.name, roster);
      logs.unshift({ bot: instance.name, ts, text });
      if (logs.length > 120) logs.pop();
    }
    if (teamSource) disaster.check(...teamSource);
    const players = [...seen].sort();
    disaster.sample(players, monitoring, ts);
    store.setDisasterWhitelist(disaster.roster().map(member => member.name));
    const count = monitoring ? players.length : null;
    if (count !== null && (count !== previousCount || ts - (history.at(-1)?.ts ?? 0) >= 60000)) {
      history.push({ ts, count });
      if (history.length > 48) history.shift();
    }
    previousCount = count;
    latest = { players, count, ts: count === null ? null : ts };
    teamSkins = skins;
  }

  hub.on('status',sample);
  sample();
  setInterval(sample, 5000).unref();

  return function serverHome(owned) {
    const states=manager.list.map(i=>observerState(i));
    const worlds={survival:0,resource:0};
    for(const state of states) if(Object.hasOwn(worlds,state))worlds[state]++;
    const stale=(states.includes('stale')&&!manager.list.some(i=>liveBot(i))) || !!latest.ts && Date.now()-latest.ts>15000;
    const summary=!states.length?'Belum ada bot terdaftar':
      (worlds.survival||worlds.resource)?'Online · Dipantau':
      states.includes('unknown')?'Online · World belum dikenali':
      states.includes('lobby')?'Online · Di lobi':
      states.includes('spawn')?'Online · Di spawn':
      stale?'Data pemantauan kedaluwarsa':
      states.includes('reconnecting')?'Menghubungkan kembali':
      states.some(s=>['login','transition','connecting','microsoft'].includes(s))?'Menghubungkan bot':
      manager.list.some(i=>i.session?.booted&&!i.session.dead)?'Online · Belum ada pengamat':'Pemantauan tidak aktif';
    const team = new Map();
    const privateBots = new Set((owned ?? []).filter(monitored).map(bot => bot.name));
    const base = manager.list.filter(monitored).filter(bot=>!bot.cfg?.ely).flatMap(bot => bot.baseLog.map(entry => {
      if (privateBots.has(bot.name)) return entry;
      const { ts, text, count } = entry;
      return { bot: bot.name, ts, text, count };
    })).sort((a, b) => b.ts - a.ts);
    for (const instance of owned ?? []) {
      const bot = liveBot(instance);
      if (!bot) continue;
      for (const name of Object.keys(bot.players || {}).filter(validName)) {
        const group = bot.teamMap?.[name]?.name;
        if (group) team.set(name, group);
      }
    }
    const disasterTeam = disaster.roster().map(member => ({
      ...member, skin:member.status === 'online' ? teamSkins.get(member.name.toLowerCase()) ?? null : null,
    }));
    for (const member of disasterTeam) if (member.status === 'online') team.set(member.name, 'Disaster');
    return {
      ...latest, summary, worlds, stale, online: latest.count === null ? null : true, history, logs, team: [...team], disasterTeam,
      base,
    };
  };
}

module.exports = createServerHome;
