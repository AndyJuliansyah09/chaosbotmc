'use strict';

const renderServerHome = (() => {
  let tab = 'Log server', signature = '', data;
  const choices = ['Log server','Log base','Tim online','Semua bot'];
  let stopMap;
  const expanded = new Map();
  function openMap(name) {
    const dialog = byId('areaMap'), surface = byId('areaSurface');
    const title = byId('areaMapTitle'), info = byId('areaInfo');
    title.textContent = 'Peta · ' + name;
    surface.replaceChildren(); info.textContent = 'Memuat radius 8 chunk…';
    byId('closeArea').onclick = () => dialog.close();
    dialog.onclose = () => { stopMap?.(); surface.replaceChildren(); };
    dialog.showModal();
    stopMap = watchAreaMap(surface, name, info, '/api/member/home-map');
  }
  function groupedLogs(pane, entries, base) {
    const groups = new Map();
    for (const entry of entries) {
      if (!groups.has(entry.bot)) groups.set(entry.bot, []);
      groups.get(entry.bot).push(entry);
    }
    const open = expanded.get(tab) ?? new Set();
    expanded.set(tab, open);
    if (!groups.size) {
      append(pane, 'p', base ? 'Belum ada kejadian di area pantau bot.' : 'Belum ada aktivitas pemantauan server.');
    }
    for (const [name, records] of groups) {
      const group = append(pane, 'details', '');
      group.className = 'home-log-group';
      group.dataset.bot = name;
      group.open = open.has(name);
      const summary = append(group, 'summary', '');
      append(summary, 'strong', name);
      append(summary, 'span', records.length + ' entri');
      group.addEventListener('toggle', () => {
        if (!group.isConnected) return;
        if (group.open) open.add(name);
        else open.delete(name);
      });
      for (const entry of records) {
        const line = append(group, 'div', '');
        append(line, 'time', new Date(entry.ts).toLocaleString('id-ID', { dateStyle:'short', timeStyle:'medium' }));
        const detail = append(line, 'div', '');
        append(detail, 'span', entry.text);
        if (entry.count > 1) append(detail, 'small', entry.count + ' perubahan blok dalam satu detik');
        const coordinates = [entry.x, entry.y, entry.z];
        if (base && entry.dimension && coordinates.every(Number.isFinite)) {
          append(detail, 'small', entry.dimension + ' · ' + coordinates.join(' / '));
        }
      }
    }
  }

  function showFleet(pane) {
    const open = expanded.get(tab) ?? new Set();
    expanded.set(tab, open);
    if (!data.fleet.length) append(pane, 'p', 'Belum ada bot terdaftar.');
    for (const bot of data.fleet) {
      const group = append(pane, 'details', '');
      group.className = 'home-log-group home-bot';
      group.dataset.bot = bot.name;
      group.open = open.has(bot.name);
      const summary = append(group, 'summary', '');
      append(summary, 'strong', bot.name);
      const badge = append(summary, 'span', stateLabels[bot.state] || bot.state);
      badge.className = 'home-status';
      badge.dataset.tone = connected.has(bot.state) ? 'online' :
        ['connecting', 'reconnecting', 'microsoft'].includes(bot.state) ? 'pending' : 'offline';
      group.ontoggle = () => {
        if (!group.isConnected) return;
        if (group.open) open.add(bot.name);
        else open.delete(bot.name);
      };
      const body = append(group, 'section', '');
      addMeter(body, 'Health', bot.health, 'health');
      addMeter(body, 'Hunger', bot.food, 'hunger');
      append(body, 'h3', 'Hotbar');
      if (bot.hotbar) {
        const slots = append(body, 'ol', '');
        slots.className = 'home-hotbar';
        for (const [index, item] of bot.hotbar.items.entries()) {
          const slot = append(slots, 'li', '');
          slot.dataset.selected = String(index === bot.hotbar.selected);
          slot.title = item ? item.title + ' (' + item.count + ')' : 'Kosong';
          append(slot, 'small', String(index + 1));
          if (!item) continue;
          if (item.icon) {
            const image = append(slot, 'img', '');
            image.src = BotMCTransport.url(item.icon);
            image.alt = item.title;
            image.loading = 'lazy';
          } else {
            append(slot, 'span', item.title);
          }
          if (item.count > 1) append(slot, 'small', String(item.count));
        }
      } else {
        append(body, 'p', 'Hotbar tersedia saat bot terhubung.');
      }
      const map = append(body, 'button', 'Buka peta 2D');
      map.disabled = !bot.mapReady;
      map.onclick = () => openMap(bot.name);
    }
  }

  function formatPlaytime(seconds) {
    if (seconds == null) return '—';
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor(seconds / 60) % 60;
    if (hours) return hours + ' j ' + minutes + ' m';
    return minutes ? minutes + ' m' : seconds + ' dtk';
  }

  const timeWib = new Intl.DateTimeFormat('id-ID', {
    timeZone:'Asia/Jakarta', dateStyle:'medium', timeStyle:'short',
  });
  const dateWib = new Intl.DateTimeFormat('id-ID', {
    timeZone:'Asia/Jakarta', weekday:'short', day:'numeric', month:'short',
  });

  function memberHead(parent, member) {
    const avatar = append(parent, 'span', '');
    avatar.className = 'disaster-avatar';
    function fallback() {
      const image = append(avatar, 'img', '');
      image.width = image.height = 32;
      image.alt = '';
      image.loading = 'lazy';
      image.referrerPolicy = 'no-referrer';
      image.onerror = () => { avatar.textContent = member.name[0].toUpperCase(); };
      image.src = 'https://minotar.net/helm/' + encodeURIComponent(member.name) + '/32';
    }
    if (!member.skin) return fallback();
    const canvas = append(avatar, 'canvas', '');
    canvas.width = canvas.height = 32;
    drawMinecraftHead(canvas, member.skin, () => { canvas.remove(); fallback(); });
  }

  function memberDetails(panel, member) {
    panel.replaceChildren();
    const lastSeen = member.lastSeen == null ? 'Belum tercatat' : timeWib.format(member.lastSeen) + ' WIB';
    const last = append(panel, 'p', '');
    append(last, 'strong', 'Terakhir terpantau online');
    append(last, 'span', lastSeen);
    const columns = append(panel, 'div', '');
    columns.className = 'disaster-detail-columns';
    const daily = append(columns, 'div', '');
    append(daily, 'h3', 'Playtime per hari');
    const days = append(daily, 'dl', '');
    for (const { date, seconds } of member.daily) {
      const row = append(days, 'div', '');
      append(row, 'dt', dateWib.format(new Date(date + 'T00:00:00+07:00')));
      append(row, 'dd', formatPlaytime(seconds));
    }
    const history = append(columns, 'div', '');
    append(history, 'h3', 'Riwayat masuk dan keluar');
    if (!member.events.length) {
      append(history, 'p', 'Belum ada riwayat tercatat.');
      return;
    }
    const labels = { joined:'Masuk terpantau', left:'Keluar dari pantauan', observed:'Mulai terpantau', paused:'Pantauan terputus' };
    const events = append(history, 'ol', '');
    for (const event of member.events) {
      const entry = append(events, 'li', '');
      append(entry, 'strong', labels[event.type] || 'Perubahan pantauan');
      const stamp = append(entry, 'time', timeWib.format(event.ts) + ' WIB');
      stamp.dateTime = new Date(event.ts).toISOString();
    }
  }

  function showDisaster(pane, members) {
    const online = members.filter(member => member.status === 'online');
    const roster = [...members].sort((a, b) =>
      Number(b.status === 'online') - Number(a.status === 'online') || a.name.localeCompare(b.name));
    const panel = append(pane, 'section', '');
    panel.className = 'disaster-roster';
    const heading = append(panel, 'header', '');
    append(heading, 'strong', 'Disaster');
    append(heading, 'span', online.length + ' dari ' + members.length + ' online').className = 'disaster-count';
    if (!roster.length) {
      append(panel, 'p', 'Daftar anggota belum diterima dari server.');
      return;
    }
    append(panel, 'p', 'Waktu tercatat selama bot memantau. Hari berganti pukul 00.00 WIB.').className = 'disaster-note';
    const list = append(panel, 'ul', '');
    const open = expanded.get(tab) ?? new Set();
    expanded.set(tab, open);
    for (const member of roster) {
      const item = append(list, 'li', '');
      const entry = append(item, 'details', '');
      entry.dataset.member = member.name;
      entry.open = open.has(member.name);
      const label = append(entry, 'summary', '');
      label.className = 'disaster-member';
      const identity = append(label, 'span', '');
      identity.className = 'disaster-identity';
      if (member.status === 'online') memberHead(identity, member);
      append(identity, 'strong', member.name);
      const status = { online:'Online', offline:'Offline', unknown:'Tidak terpantau' }[member.status];
      const badge = append(label, 'span', status);
      badge.className = 'home-status';
      badge.dataset.tone = member.status === 'unknown' ? 'pending' : member.status;
      const metrics = append(item, 'dl', '');
      for (const [name, value] of [
        ['Hari ini', member.daySeconds], ['7 hari', member.weekSeconds], ['Uptime', member.uptimeSeconds],
      ]) {
        const metric = append(metrics, 'div', '');
        append(metric, 'dt', name);
        append(metric, 'dd', formatPlaytime(value));
      }
      const details = append(entry, 'div', '');
      details.className = 'disaster-member-details';
      if (entry.open) memberDetails(details, member);
      entry.addEventListener('toggle', () => {
        if (!entry.isConnected) return;
        if (entry.open) {
          open.add(member.name);
          if (!details.childElementCount) memberDetails(details, member);
        } else {
          open.delete(member.name);
        }
      });
    }
  }

  function rows() {
    const pane = byId('homeRows');
    const focusedBot = document.activeElement?.closest('.home-log-group')?.dataset.bot;
    const focusedMember = document.activeElement?.closest('[data-member]')?.dataset.member;
    const position = pane.scrollTop;
    pane.replaceChildren();
    byId('homePaneTitle').textContent = tab;
    for (const button of byId('homeMenu').children) button.setAttribute('aria-pressed', String(button.textContent === tab));
    if (tab === 'Log server') {
      groupedLogs(pane, data.logs, false);
    } else if (tab === 'Log base') {
      groupedLogs(pane, data.base, true);
    } else if (tab === 'Tim online') {
      showDisaster(pane, data.disasterTeam ?? []);
      pane.scrollTop = position;
      if (focusedMember) {
        [...pane.querySelectorAll('[data-member]')].find(entry => entry.dataset.member === focusedMember)
          ?.querySelector('summary')?.focus({ preventScroll:true });
      }
    } else {
      showFleet(pane);
    }
    if (focusedBot) {
      [...pane.children].find(group => group.dataset.bot === focusedBot)?.querySelector('summary')?.focus({ preventScroll:true });
    }
  }
  return function render(payload) {
    const { ts, ...display } = payload;
    const key = JSON.stringify(display);
    if (key === signature) return;
    data = payload; signature = key;
    const menu = byId('homeMenu');
    if (!menu.childElementCount) {
      for (const label of choices) append(menu,'button',label).onclick = () => { tab=label; rows(); };
      byId('copyGokil').onclick = async () => {
        try { await navigator.clipboard.writeText('play.gokilcraft.club'); byId('copyMsg').textContent='Alamat disalin'; }
        catch { byId('copyMsg').textContent='Salin alamat di atas secara manual.'; }
      };
    }
    const status = byId('gokilStatus');
    status.textContent = data.summary || (data.online ? 'Online · dipantau bot' : 'Pemantauan tidak aktif');
    if(data.worlds) status.textContent += ' · Survival '+(data.worlds.survival||'belum dipantau')+' · Resource '+(data.worlds.resource||'belum dipantau');
    status.dataset.online = String(data.online === true && !data.stale);
    byId('playerCount').textContent = data.count == null ? '—' : data.count + ' terpantau';
    const roster = byId('homeRoster');
    roster.replaceChildren();
    for (const name of data.players) {
      const slot = append(roster,'div','');
      const img = append(slot,'img','');
      img.loading='lazy'; img.width=32; img.height=32; img.alt=''; img.referrerPolicy='no-referrer';
      img.onerror=()=>img.replaceWith(Object.assign(document.createElement('b'),{textContent:name[0]}));
      img.src='https://minotar.net/helm/'+encodeURIComponent(name)+'/32';
      append(slot,'span',name);
    }
    if (!data.players.length) append(roster,'p',data.online ? 'Bot belum melihat pemain di daftar server.' : 'Menunggu bot tersambung ke Gokilcraft.');
    const graph = byId('homeTrend'), ctx = graph.getContext('2d');
    ctx.clearRect(0,0,graph.width,graph.height);
    const series = data.history;
    if (series.length) {
      const max=Math.max(...series.map(p=>p.count)), min=Math.min(...series.map(p=>p.count));
      ctx.beginPath();ctx.strokeStyle=ctx.fillStyle='#95e6cd';ctx.lineWidth=3;
      series.forEach((p,i)=>{
        const x=8+(graph.width-16)*(p.ts-series[0].ts)/Math.max(1,series.at(-1).ts-series[0].ts);
        const y=max===min?32:54-44*(p.count-min)/(max-min);
        if(i) ctx.lineTo(x,y); else ctx.moveTo(x,y);
        if(series.length===1){ctx.arc(x,y,4,0,Math.PI*2);ctx.fill();}
      });ctx.stroke();
    }
    const desc = series.length > 1 ? series.length + ' sampel · ' + series.at(-1).count + ' pemain terakhir' : series.length ? 'Sampel pertama · ' + series[0].count + ' pemain' : 'Menunggu data server';
    byId('homeTrendInfo').textContent=desc;
    graph.setAttribute('aria-label',desc);
    rows();
  };
})();

