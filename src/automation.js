'use strict';

const targets = ['zombie','skeleton','spider','cave_spider','husk','drowned','stray','slime','magma_cube','silverfish','witch','blaze','zombie_villager'];
const defaults = {
  paused:false, hit:false, target:'zombie', interval:1000, reach:3, eat:null, hunger:14,
  antiStuck:true, reconnect:true, retries:8, emergency:4, notify:false, from:'', until:'', rodMin:6, recast:600,
};
const actions = new Set(['Start fishing','Stop fishing','Start auto hit','Stop auto hit']);

function settings(cfg) {
  return {...defaults, rodMin:cfg.fishingOpts?.rodMinLeft ?? 6, recast:cfg.fishingOpts?.recastDelay ?? 600, ...cfg.automation};
}

function validateHit(c) {
  if (!targets.includes(c.target) || !Number.isInteger(c.interval) || c.interval<500 || c.interval>60000 ||
      !Number.isFinite(c.reach) || c.reach<1 || c.reach>3) throw Error('Periksa mob, jeda 500–60000 ms dan jarak 1–3 blok.');
}

function validateSettings(c) {
  validateHit(c);
  for (const [key,min,max] of [['hunger',1,19],['retries',0,50],['emergency',0,19],['rodMin',0,64],['recast',250,60000]]) {
    if (!Number.isInteger(c[key]) || c[key]<min || c[key]>max) throw Error('Periksa '+key+' ('+min+'–'+max+').');
  }
  for (const key of ['paused','hit','reconnect','notify','antiStuck']) {
    if (typeof c[key]!=='boolean') throw Error('Pengaturan otomatisasi tidak valid.');
  }
  if (c.eat!==null && typeof c.eat!=='boolean') throw Error('Auto Eat tidak valid.');
  if (c.from!=='' || c.until!=='') {
    const time = value=>typeof value==='string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
    if (!time(c.from) || !time(c.until) || c.from===c.until) throw Error('Tentukan jam mulai dan selesai yang berbeda.');
  }
  return Object.fromEntries(Object.keys(defaults).map(key=>[key,c[key]]));
}

function pauseReason(session,now=Date.now()) {
  const c=session?.automation;
  if (!c) return '';
  if (c.paused) return 'Dijeda oleh pemilik';
  if (typeof session.emergencyStop==='string') return session.emergencyStop;
  if (session.emergencyStop) return 'Darurat · periksa HP lalu lanjutkan';
  if (c.from) {
    const time=new Date(now+7*3600000).toISOString().slice(11,16);
    const inside=c.from<c.until ? time>=c.from && time<c.until : time>=c.from || time<c.until;
    if (!inside) return 'Di luar jadwal WIB';
  }
  return '';
}

function moduleAction(session,type,c={}) {
  if (type==='Start auto hit') {
    validateHit(c);
    session.setFishing(false);
    session.hit={target:c.target,interval:c.interval,reach:c.reach};
  }
  if (type==='Stop auto hit') session.hit=null;
  if (type==='Start fishing') session.setFishing(true);
  if (type==='Stop fishing') session.setFishing(false);
}

function hitTick(session,now) {
  const bot=session.bot;
  const config=session.hit;
  if (!config || now<session.nextHit || !session.booted || session.dead || session.manual ||
      session.macroControl || session.macroEating || session.fishingEnabled || session.casting ||
      session.fisher?.busy?.() || pauseReason(session,now) || bot.currentWindow || bot.inventory?.selectedItem ||
      bot.targetDigBlock || bot.usingHeldItem || bot.macroDialog?.read() || !(bot.health>0)) return;
  const mob=bot.entityAtCursor(config.reach);
  if (!mob || mob.type==='player' || mob.username || mob.isValid===false || mob.name!==config.target ||
      !targets.includes(mob.name) || bot.entities[mob.id]!==mob || mob.position.distanceTo(bot.entity.position)>config.reach) return;
  session.nextHit=now+config.interval;
  bot.attack(mob);
}

module.exports={settings,validateSettings,validateHit,pauseReason,moduleAction,hitTick,actions};
