'use strict';
const { validName, wib } = require('./observers');
const { pos } = require('./ely-radar');
const help = [
  'b!elybot <perintah> [bot]',
  'status • list • health • stats • supply • cycle • progress • map • logs • config',
  'start • stop • land • pause • resume • standby • refill • orbit stop',
  'target <nama> • target remove <nama> • target list • target info/history <nama>',
  'online • offline • tracking • radar • history [halaman] • find/lastseen <nama>',
  'area <x0> <z0> <x1> <z1> • altitude <Y> [bot] • world <survival|resource|both> [bot] • auto on/off',
  'tpa add/remove <nama> [bot] • tpa list [bot] • tpa air on/off [bot] • tpa on/off [bot]',
].join('\n');
function commandHandler(ctx) {
  const { db, unit, select, change, configure, snapshot, history, config, manager, members, refresh } = ctx;
  const line = (r) => r.player + ' · ' + r.world + ' · ' + pos(r) + ' · ' + wib(r.ts) + ' · ' + r.bot;
  function command(actor, input) {
    if (!actor.admin && !members.account(actor.id)) throw Error('Akun tidak aktif.');
    const text = String(input).replace(/\\_/g, '_').trim().toLowerCase();
    const [cmd, a, b, c, d, ...rest] = text.split(/\s+/);
    const owner = actor.id || 'admin';
    if (cmd === 'help' || !cmd) return help;
    const audit = () => {
      db.audit(owner, text);
      refresh();
    };
    if (['start', 'stop', 'resume', 'pause', 'standby', 'refill', 'land'].includes(cmd)) {
      if (b) throw Error('Pilih satu nama bot atau kosongkan.');
      change(actor, a, { start: 'run', resume: 'run' }[cmd] || cmd);
      audit();
      return 'ElyBot · ' + (a || 'semua') + ' · ' + (cmd === 'stop' ? 'berhenti setelah landing aman' : cmd);
    }
    if (cmd === 'target') {
      if (a === 'list')
        return (
          snapshot(actor)
            .targets.map((t) => t.player + ' · ' + t.state + (t.mine ? ' · milikmu' : ''))
            .join('\n') || 'Belum ada target'
        );
      if (['info', 'history', 'remove'].includes(a) && !validName(b)) throw Error('Tentukan pemain.');
      if (['info', 'history'].includes(a))
        return command(actor, (a === 'info' ? 'find ' : 'history-player ') + b);
      const remove = a === 'remove',
        p = remove ? b : a;
      if (!validName(p) || c || (!remove && b)) throw Error('Nama target tidak valid.');
      if (remove) {
        const result = actor.admin
          ? db.run('DELETE FROM targets WHERE player=?', p)
          : db.run('DELETE FROM targets WHERE player=? AND owner=?', p, owner);
        if (!result.changes) return 'Target ini tidak ada di daftar milikmu.';
      } else db.run('INSERT OR IGNORE INTO targets VALUES(?,?)', owner, p);
      audit();
      return p + (remove ? ' dihapus dari daftarmu.' : ' ditambahkan sebagai target.');
    }
    if (cmd === 'orbit' && a === 'stop') {
      for (const i of select(b)) unit(i).skipOrbitUntil = Date.now() + 60000;
      audit();
      return 'Orbit dilepas selama 60 detik.';
    }
    if (cmd === 'tpa') {
      const name = ['on', 'off', 'list'].includes(a) ? b : c;
      const bots = select(name);
      if (a === 'list') return bots.map((i) => i.name + ' · ' + unit(i).allow.join(', ')).join('\n');
      if (bots.some((i) => !members.owns(actor, i) && !members.account(owner)?.whatsappAdmin))
        throw Error('Allowlist hanya dapat diatur pemilik atau admin.');
      for (const i of bots) {
        const u = unit(i);
        if (['add', 'remove'].includes(a) && validName(b)) {
          u.allow = u.allow.filter((n) => n !== b);
          if (a === 'add') {
            u.allow.push(b);
            u.tpa = true;
          }
        } else if (a === 'air' && ['on', 'off'].includes(b)) u.air = b === 'on';
        else if (['on', 'off'].includes(a)) u.tpa = a === 'on';
        else throw Error('Periksa opsi TPA.');
        ctx.save(u);
      }
      audit();
      return 'Pengaturan TPA disimpan.';
    }
    if (['world', 'altitude', 'auto', 'area'].includes(cmd)) {
      if (cmd === 'area' && !rest.length) configure({ area: [a, b, c, d].map(Number) });
      else if (cmd === 'auto' && ['on', 'off'].includes(a)) configure({ auto: a === 'on' });
      else if (['world', 'altitude'].includes(cmd)) {
        const value = cmd === 'world' ? a : Number(a);
        if (
          cmd === 'world'
            ? !['survival', 'resource', 'both'].includes(value)
            : !Number.isSafeInteger(value) || value < 1
        )
          throw Error('World atau ketinggian tidak valid.');
        if (!b) configure({ [cmd]: value });
        else
          for (const i of select(b)) {
            const u = unit(i);
            u[cmd === 'world' ? 'preferred' : 'altitude'] = value;
            ctx.save(u);
          }
      } else throw Error('Pengaturan tidak valid.');
      audit();
      return 'Pengaturan patroli diperbarui.';
    }
    if (['history', 'history-player', 'find', 'lastseen'].includes(cmd)) {
      if (cmd !== 'history' && !validName(a)) throw Error('Tentukan pemain.');
      const rows = cmd === 'history' ? history(null, a) : history(a);
      return (
        'Terakhir terlihat\n' +
        (rows
          .slice(0, ['find', 'lastseen'].includes(cmd) ? 1 : 10)
          .map(line)
          .join('\n') || 'Belum ada observasi.')
      );
    }
    const data = snapshot(actor, 1, cmd === 'map');
    if (cmd === 'config')
      return (
        'Area ' +
        config.area.join(' ') +
        ' · Y ' +
        config.altitude +
        ' · ' +
        config.world +
        ' · auto ' +
        (config.auto ? 'on' : 'off') +
        (data.checks?.length ? '\nBelum tersedia · ' + data.checks.join(', ') : '')
      );
    if (cmd === 'logs')
      return data.logs.map((row) => wib(row.ts) + ' ' + row.action).join('\n') || 'Belum ada log.';
    if (['online', 'offline'].includes(cmd))
      return (
        data.targets
          .filter((t) => t.state === cmd)
          .map((t) => t.player)
          .join(', ') || 'Tidak ada target ' + cmd
      );
    if (cmd === 'radar' || cmd === 'tracking')
      return (
        data.bots
          .flatMap((i) => (cmd === 'radar' ? i.seen : i.focus ? [i.focus] : []))
          .map(line)
          .join('\n') || 'Tidak ada pemain terlihat.'
      );
    const progress = Object.entries(data.worlds).map(([world, r]) => {
      let result =
        world +
        ' · putaran ' +
        r.cycle +
        ' · ' +
        r.percent +
        '% (' +
        r.scanned +
        '/' +
        r.total +
        ')' +
        (r.eta ? ' · ±' + Math.ceil(r.eta / 60) + ' menit' : '');
      if (cmd === 'map')
        for (let y = 0; y < 64; y += 8) {
          result += '\n';
          for (let x = 0; x < 64; x += 8) {
            let n = 0;
            for (let z = y; z < y + 8; z++) for (let j = x; j < x + 8; j++) n += r.grid[z * 64 + j];
            result += n >= 6400 ? '▓' : n ? '▒' : '·';
          }
        }
      return result;
    });
    if (['cycle', 'progress', 'map', 'stats'].includes(cmd)) return progress.join('\n');
    if (!['status', 'list', 'health', 'supply'].includes(cmd)) return help;
    const bots = data.bots.filter((i) => !a || i.name.toLowerCase() === a);
    return [
      ...progress,
      ...bots.map(
        (i) =>
          i.name +
          ' · ' +
          i.phase +
          ' · ' +
          i.world +
          (i.position ? ' ' + pos(i.position) : '') +
          (i.supply ? ' · ' + i.supply.rockets + ' roket · ' + i.supply.wings + '%' : '') +
          (i.reason ? ' · ' + i.reason : ''),
      ),
      ...(cmd === 'status'
        ? ['Terakhir terlihat', ...data.history.slice(0, 5).map(line), 'b!elybot history [halaman]']
        : []),
    ].join('\n');
  }
  return command;
}
module.exports = { commandHandler };
