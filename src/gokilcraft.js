'use strict';

const { createDisasterTeam } = require('./disaster-team');
const { profileSkin } = require('./skins');
const { formatMinecraftChat } = require('./minecraft-chat');

const hosts = new Set(['play.gokilcraft.club', 'gracia.gokilcraft.club', 'gokilcraft.club']);
const validName = name => /^\.?[A-Za-z0-9_]{1,16}$/.test(name);
const isGokilcraft = bot => hosts.has(String(bot.server?.host).toLowerCase());

function liveBot(instance) {
  const session = instance.session;
  if (isGokilcraft(instance) && session?.booted && !session.dead && session.bot?.entity) {
    return session.bot;
  }
}

function createServerHome(manager, hub, members, store) {
  const disaster = createDisasterTeam(hub);
  const history = [], logs = [];
  const counts = new Map();
  const watchedTabs = new WeakSet();
  let previousCount = null;
  let latest = { players: [], count: null, ts: null };
  let teamSkins = new Map();
  let previousPlayers = null;
  members.setOnlinePlayers(() => latest.players);

  function notify(kind, name, text) {
    members.notifyPlayer(kind, name, text).catch(error => console.error('[player notify]', error.message));
  }

  function sample() {
    const seen = new Set();
    const skins = new Map();
    const ts = Date.now();
    let monitoring = false;
    let teamSource;
    const watched = manager.list.filter(isGokilcraft);
    const configured = new Set(watched.map(bot => bot.name));
    for (const name of counts.keys()) if (!configured.has(name)) counts.delete(name);
    for (const instance of watched) {
      const bot = liveBot(instance);
      const players = bot ? Object.keys(bot.players || {}).filter(validName).sort() : null;
      if (players) {
        if (!watchedTabs.has(bot) && typeof bot.on === 'function') {
          watchedTabs.add(bot);
          const refresh = () => sample();
          bot.on('message', (component, position) => {
            if (position !== 'system' || liveBot(instance) !== bot) return;
            const event = (component.unsigned || component).json;
            const text = formatMinecraftChat(event, bot.registry?.language).text.trim();
            const translated = /^death\.(?:attack|fell)\./.test(event?.translate);
            const victim = translated && event.with?.[0];
            const skullDeath = /^☠\uFE0F?\s+(\.?[A-Za-z0-9_]{1,16})\s+\S[^\r\n]*$/u.exec(text);
            const name = translated ? formatMinecraftChat(victim || '').text.trim() : skullDeath?.[1];
            if (typeof name !== 'string' || !validName(name) || !text) return;
            const key = name.toLowerCase();
            const online = manager.list.some(observer =>
              Object.keys(liveBot(observer)?.players || {}).some(player => player.toLowerCase() === key));
            if (online) notify('death', name, text);
          });
          bot.on('playerJoined', refresh);
          bot.on('playerLeft', refresh);
        }
        monitoring = true;
        teamSource ??= [instance, bot];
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
    const present = monitoring ? new Map(players.map(name => [name.toLowerCase(), name])) : null;
    if (present && previousPlayers) {
      for (const [key, name] of present) {
        if (!previousPlayers.has(key)) notify('online', name, '🟢 ' + name + ' sekarang online.');
      }
    }
    previousPlayers = present;
    const count = monitoring ? players.length : null;
    if (count !== null && (count !== previousCount || ts - (history.at(-1)?.ts ?? 0) >= 60000)) {
      history.push({ ts, count });
      if (history.length > 48) history.shift();
    }
    previousCount = count;
    latest = { players, count, ts: count === null ? null : ts };
    teamSkins = skins;
  }

  sample();
  setInterval(sample, 5000).unref();

  return function serverHome(owned) {
    const team = new Map();
    const privateBots = new Set((owned ?? []).filter(isGokilcraft).map(bot => bot.name));
    const base = manager.list.filter(isGokilcraft).flatMap(bot => bot.baseLog.map(entry => {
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
      ...latest, online: latest.count === null ? null : true, history, logs, team: [...team], disasterTeam,
      base,
    };
  };
}

module.exports = createServerHome;
