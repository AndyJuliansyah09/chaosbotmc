'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {FILE}=require('./config');

function location(cfg) {
  const id=crypto.createHash('sha256').update(JSON.stringify([cfg.owner,cfg.authId])).digest('hex');
  return path.join(path.dirname(FILE),'data','microsoft',id+'.enc');
}

function accountCache(cfg, active, refreshMinecraftToken = false) {
  const file=location(cfg);
  const secret=process.env.BOTMC_MEMBER_KEY;
  if (!/^[a-f0-9]{64}$/i.test(secret ?? '')) throw Error('Kunci penyimpanan akun belum siap.');
  const key=crypto.hkdfSync('sha256',Buffer.from(secret,'hex'),cfg.authId,'BotMC Microsoft '+cfg.owner,32);
  let data={};
  if (fs.existsSync(file)) {
    const raw=fs.readFileSync(file);
    const decipher=crypto.createDecipheriv('aes-256-gcm',key,raw.subarray(0,12));
    decipher.setAuthTag(raw.subarray(12,28));
    data=JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)),decipher.final()]).toString());
  }
  if (refreshMinecraftToken) {
    delete data.mca;
  }
  return ({cacheName})=>{
    if (!/^[a-z0-9_-]+$/i.test(cacheName)) throw Error('Cache tidak valid.');
    async function setCached(value) {
      if (!active()) throw Error('Sesi dibatalkan.');
      data[cacheName]=value;
      const iv=crypto.randomBytes(12);
      const cipher=crypto.createCipheriv('aes-256-gcm',key,iv);
      const body=Buffer.concat([cipher.update(JSON.stringify(data)),cipher.final()]);
      fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
      fs.writeFileSync(file+'.tmp',Buffer.concat([iv,cipher.getAuthTag(),body]),{mode:0o600});
      fs.renameSync(file+'.tmp',file);
    }
    return {
      getCached:async()=>data[cacheName] ?? {},
      setCached,
      setCachedPartial:async value=>setCached({...data[cacheName],...value}),
      reset:async()=>{await setCached({});return {};},
    };
  };
}
function clearAccount(cfg) {
  if (cfg.auth!=='microsoft') return;
  const file=location(cfg);
  for (const name of [file,file+'.tmp']) {
    if (fs.existsSync(name)) fs.unlinkSync(name);
  }
}
module.exports={accountCache,clearAccount};
