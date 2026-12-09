'use strict';

const renderServerHome = (() => {
  let tab = 'Log server', signature = '', data, bots;
  const choices = ['Log server','Log base','Tim online','Semua bot'];
  let stopMap;
  function openMap(name) {
    const dialog = byId('areaMap'), surface = byId('areaSurface');
    const title = byId('areaMapTitle'), info = byId('areaInfo');
    title.textContent = 'Peta · ' + name;
    surface.replaceChildren(); info.textContent = 'Memuat radius 8 chunk…';
    byId('closeArea').onclick = () => dialog.close();
    dialog.onclose = () => { stopMap?.(); surface.replaceChildren(); };
    dialog.showModal();
    stopMap = watchAreaMap(surface, name, info);
  }
  function rows() {
    const pane = byId('homeRows');
    pane.replaceChildren();
    byId('homePaneTitle').textContent = tab;
    for (const button of byId('homeMenu').children) button.setAttribute('aria-pressed', String(button.textContent === tab));
    function row(first, second) {
      const line = append(pane,'div','');
      append(line,'span',first); append(line,'span',second);
    }
    if (tab === choices[0]) {
      for (const log of data.logs) row(new Date(log.ts).toLocaleTimeString('id-ID'), log.text);
      if (!data.logs.length) append(pane,'p','Belum ada perubahan status yang tercatat.');
    } else if (tab === 'Log base') {
      for (const e of data.base) {
        const line = append(pane,'div','');
        append(line,'time',new Date(e.ts).toLocaleTimeString('id-ID'));
        const detail = append(line,'div','');
        append(detail,'strong',e.bot + ' · ' + e.text);
        if (e.count > 1) append(detail,'small',e.count + ' perubahan blok dalam satu detik');
        append(detail,'small',e.dimension + ' · ' + [e.x,e.y,e.z].join(' / '));
      }
      if (!data.base.length) append(pane,'p','Menunggu aktivitas di area render bot akun ini.');
    } else if (tab === 'Tim online') {
      for (const [name, group] of data.team) row(name,group);
      if (!data.team.length) append(pane,'p','Data tim tersedia saat bot di Gokilcraft menerima daftar tim dari server.');
    } else {
      for (const b of bots) {
        const entry = append(pane,'div','');
        entry.className = 'fleet-row';
        const detail = append(entry,'div','');
        append(detail,'strong',b.name);
        append(detail,'small',b.pos ? b.dimension + ' · X ' + b.pos.x + '   Y ' + b.pos.y + '   Z ' + b.pos.z : 'Lokasi belum tersedia');
        append(entry,'span',stateLabels[b.activity] || b.activity || stateLabels[b.state] || b.state);
        const button = append(entry,'button','Peta 2D');
        button.disabled = !b.pos;
        button.setAttribute('aria-label','Lihat peta 2D '+b.name);
        button.onclick = () => openMap(b.name);
      }
      if (!bots.length) append(pane,'p','Belum ada bot di akun ini.');
    }
  }
  return function render(payload, list) {
    const key = JSON.stringify([payload,list.map(b=>[b.name,b.state,b.activity,b.dimension,b.pos])]);
    if (key === signature) return;
    data = payload; bots = list; signature = key;
    const menu = byId('homeMenu');
    if (!menu.childElementCount) {
      for (const label of choices) append(menu,'button',label).onclick = () => { tab=label; rows(); };
      byId('copyGokil').onclick = async () => {
        try { await navigator.clipboard.writeText('play.gokilcraft.club'); byId('copyMsg').textContent='Alamat disalin'; }
        catch { byId('copyMsg').textContent='Salin alamat di atas secara manual.'; }
      };
    }
    const status = byId('gokilStatus');
    status.textContent = data.stale ? 'Pembaruan tertunda' : data.online === null ? 'Belum tersedia' : data.online ? 'Online' : 'Offline';
    status.dataset.online = String(data.online === true && !data.stale);
    byId('playerCount').textContent = data.count == null ? '—' : data.count + (data.max == null ? '' : ' / ' + data.max);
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
    if (!data.players.length) append(roster,'p',data.count === 0 ? 'Belum ada pemain online.' : 'Daftar nama pemain belum tersedia dari server.');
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

