'use strict';
const { validName, wib } = require('./observers');
function subscriptions({ ops, manager, settings, group, setNotifyPlayer }) {
  function history(player) {
    return ops.all('SELECT kind,ts FROM events WHERE player=? ORDER BY id DESC LIMIT 12', player);
  }
  function status(p) {
    return manager.observers?.status(p) || 'unknown';
  }
  function panel(a) {
    const names = a?.onlinePlayers || [];
    const recent = ops.all(
      "SELECT e.kind,e.player,e.ts FROM events e JOIN subscriptions s ON e.player=s.player AND s.owner=? AND s.kind=CASE WHEN e.kind='death' THEN 'death' ELSE 'online' END ORDER BY e.id DESC LIMIT 40",
      a?.id || '',
    );
    const delivery = ops.all(
      'SELECT state,count(*) AS n FROM outbox WHERE ts>? GROUP BY state',
      Date.now() - 86400000,
    );
    return {
      configured: !!group(),
      selected: names.map((player) => ({
        player,
        state: status(player),
        last: ops.get('SELECT state,since FROM presence WHERE player=?', player),
      })),
      recent,
      delivery,
      failures: ops.all('SELECT ts,error FROM outbox WHERE error IS NOT NULL ORDER BY id DESC LIMIT 4'),
    };
  }
  function command(a, input) {
    const words = input.trim().replace(/\\_/g, '_').split(/\s+/);
    const first = words.shift().toLowerCase();
    let kind = first === 'player' ? 'online' : first;
    if (first === 'player' && words[0]?.toLowerCase() === 'online') words.shift();
    const [player, mode, extra] = words;
    if (first === 'list' || first === 'status' || player?.toLowerCase() === 'list') {
      return [
        'Langganan kamu · ' + (group() ? 'grup tersimpan' : 'grup belum diatur'),
        ...['death', 'online']
          .filter((k) => !['death', 'online'].includes(kind) || k === kind)
          .map(
            (k) =>
              (k === 'death' ? 'Death' : 'Online & offline') +
              ' · ' +
              ((a[k + 'Players'] || []).join(', ') || 'kosong'),
          ),
      ].join('\n');
    }
    if (first === 'player' && ['status', 'history'].includes(player?.toLowerCase()) && validName(mode))
      return [
        mode + ' · ' + status(mode),
        ...history(mode)
          .filter((e) => e.kind !== 'death')
          .map((e) => wib(e.ts) + ' · ' + e.kind),
      ].join('\n');
    if (
      !['online', 'death'].includes(kind) ||
      !validName(player) ||
      extra ||
      (mode && mode.toLowerCase() !== 'off')
    )
      return 'b!notify death <player> [off]\nb!notify player online <player> [off]\nb!notify list';
    const on = !mode;
    const changed = setNotifyPlayer(a, kind, player, on);
    if (!changed && !on) return 'Kamu tidak memiliki langganan ini untuk ' + player + '.';
    return (
      'Langganan kamu · ' +
      (kind === 'death' ? 'Death' : 'Online & offline') +
      ' ' +
      player +
      ' ' +
      (on ? 'aktif' : 'dimatikan') +
      (!group()
        ? ' · grup belum diatur'
        : kind === 'death' && settings.deathEnabled === false
          ? ' · layanan dijeda admin'
          : '')
    );
  }
  return { panel, command };
}
module.exports = { subscriptions };
