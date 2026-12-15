'use strict';
window.BotModules = (()=>{
  const mobs=['zombie','skeleton','spider','cave_spider','husk','drowned','stray','slime','magma_cube','silverfish','witch','blaze','zombie_villager'];
  function icon(name) {
    const ns='http://www.w3.org/2000/svg';
    const el=document.createElementNS(ns,'svg');
    const use=document.createElementNS(ns,'use');
    el.setAttribute('aria-hidden','true');
    el.setAttribute('viewBox','0 0 24 24');
    el.classList.add('bot-symbol');
    use.setAttribute('href','/assets/macro-icons.svg#'+name);
    el.append(use);
    return el;
  }
  function action(parent,title,handler,symbol) {
    const button=append(parent,'button',title);
    button.type='button';
    if(symbol) button.prepend(icon(symbol));
    button.onclick=async()=>{
      button.disabled=true;
      try { await handler(); }
      catch(error){feedback(error.message);}
      finally { button.disabled=false; }
    };
    return button;
  }
  const post=body=>api('/api/member/macros',body);
  async function change(bot,command,on) {
    await post({action:'automation',bot:bot.name,command,on,revision:bot.modules.revision});
    await refresh();
  }
  async function configure(bot) {
    const {revision,policy}=await post({action:'automation',bot:bot.name});
    const dialog=append(document.body,'dialog','');
    dialog.className='bot-settings';
    dialog.onclose=()=>dialog.remove();
    const header=append(dialog,'header','');
    append(header,'strong',(bot.displayName || bot.name)+' · Otomatisasi');
    action(header,'Tutup',()=>dialog.close());
    const form=append(dialog,'form','');
    const fields=[
      ['target','Auto Hit · mob di arah pandang',mobs],
      ['interval','Jeda hit (ms)',500,60000],['reach','Jarak (blok)',1,3,0.1],
      ['rodMin','Sisa durability minimum',0,64],['recast','Lempar ulang (ms)',250,60000],
      ['hunger','Auto Eat · lapar ≤',1,19],['emergency','Jeda darurat · HP ≤ (0 mati)',0,19],
      ['antiStuck','Anti Stuck · ulangi Walk to sekali','checkbox'],
      ['reconnect','Sambungkan ulang','checkbox'],['retries','Batas coba ulang',0,50],
      ['from','Mulai (WIB)','time'],['until','Selesai (WIB)','time'],
      ['notify','WAHA pribadi jika gagal · maks. sekali per 5 menit','checkbox'],
    ];
    for (const [key,title,type,max,step] of fields) {
      const label=append(form,'label',title);
      const el=append(label,Array.isArray(type)?'select':'input','');
      el.name=key;
      if (Array.isArray(type)) for(const mob of type) el.add(new Option(mob,mob));
      else if (typeof type==='number') Object.assign(el,{type:'number',min:type,max,step:step||1,required:true});
      else el.type=type;
      if (type==='checkbox') el.checked=policy[key];
      else el.value=policy[key];
    }
    append(form,'small','Kosongkan kedua jam agar modul aktif sepanjang hari. Jeda darurat perlu dilanjutkan secara manual.');
    const status=append(form,'output','');
    const submit=append(form,'button','Simpan pengaturan');
    submit.className='primary';
    form.onsubmit=async event=>{
      event.preventDefault();
      for (const [key] of fields) {
        const field=form.elements.namedItem(key);
        policy[key]=field.type==='checkbox'?field.checked:field.type==='number'?field.valueAsNumber:field.value;
      }
      submit.disabled=true;
      try {
        await post({action:'automation',bot:bot.name,command:'save',revision,policy});
        dialog.close();
        await refresh();
      } catch(e) {status.textContent=e.message;}
      finally {submit.disabled=false;}
    };
    dialog.showModal();
    const stats=append(dialog,'section','');
    append(stats,'h4','24 jam terakhir · WIB');
    const {rows}=await post({action:'stats',bot:bot.name});
    const totals=new Map();
    for(const {hour,metric,value} of rows) {
      if (!totals.has(hour)) totals.set(hour,{});
      totals.get(hour)[metric]=value;
    }
    if(!rows.length) append(stats,'small','Belum ada aktivitas tercatat.');
    for(const [hour,row] of totals) {
      const time=new Date(hour*3600000).toLocaleTimeString('id-ID',{timeZone:'Asia/Jakarta',hour:'2-digit',minute:'2-digit'});
      append(stats,'p',time+' · '+(row.fish||0)+' tangkapan · '+(row.blocks||0)+' blok · '+(row.income||0).toLocaleString('id-ID')+' pendapatan tercatat');
    }
  }
  function render(parent,bot) {
    const state=bot.modules;
    const panel=append(parent,'section','');
    panel.className='bot-modules';
    const header=append(panel,'header','');
    append(header,'strong',state.reason || (state.paused?'Dijeda':'Kontrol · '+state.control));
    action(header,'Pengaturan & statistik',()=>configure(bot),'settings');
    const row=append(panel,'div','');
    row.className='module-switches';
    for (const [key,title,symbol] of [['fishing','Auto Fishing','fish'],['hit','Auto Hit','target'],['eat','Auto Eat','apple']]) {
      const toggle=action(row,title,()=>change(bot,key==='fishing'?'fish':key,!state[key]),symbol);
      toggle.setAttribute('aria-pressed',String(state[key]));
      append(toggle,'small',state[key]?'ON':'OFF');
    }
    const footer=append(panel,'footer','');
    const stopped=state.paused || state.emergency;
    action(footer,stopped?'Lanjutkan':'Stop semua',()=>change(bot,stopped?'resume':'pause'),stopped?'player-play':'player-stop').className='module-stop';
    const lobby=append(footer,'a','Login & Lobi');
    lobby.href='/member?view=macros&lobby='+encodeURIComponent(bot.name);
    const macro=append(footer,'a','Macros');
    macro.href='/member?view=macros&bot='+encodeURIComponent(bot.name);
    if (bot.canLinkMicrosoft) renderMicrosoft(panel,bot);
  }
  function renderMicrosoft(parent,bot) {
    if (!bot.deviceCode && bot.state !== 'microsoft' && !bot.username) return;
    const auth=append(parent,'section','');
    const control=async action=>{
      await api('/api/member/control',{name:bot.name,action});
      await refresh();
    };
    if (bot.deviceCode) {
      append(auth,'strong','Kode perangkat Microsoft');
      append(auth,'p','Buka microsoft.com/link sendiri. Masukkan kode hanya jika Anda baru meminta akses untuk bot ini. Periksa aplikasi dan izin di Microsoft.');
      append(auth,'code',bot.deviceCode.code);
      const expires=append(auth,'small','');
      const update=()=>{
        const left=Math.ceil((bot.deviceCode.expires-Date.now())/1000);
        if (left<=0) {auth.replaceChildren('Kode kedaluwarsa. Minta kode baru.');return;}
        expires.textContent=' '+Math.floor(left/60)+':'+String(left%60).padStart(2,'0');
        if (auth.isConnected) setTimeout(update,1000);
      };
      update();
      action(auth,'Salin kode',()=>navigator.clipboard.writeText(bot.deviceCode.code),'copy');
      action(auth,'Batalkan',()=>control('stop'));
    }
    if (bot.state==='microsoft') action(auth,'Kode baru',()=>control('restart'));
    if (bot.username) action(auth,'Putuskan akun Microsoft',async()=>{
      if (confirm('Hentikan '+(bot.displayName || bot.name)+' dan hapus sesi Microsoft lokal?')) await control('unlink');
    });
  }
  return {render,renderMicrosoft,icon,mobs};
})();
