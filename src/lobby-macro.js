'use strict';

function lobbySteps(lobby, auth) {
  if (Array.isArray(lobby.steps)) return auth === 'microsoft' ? lobby.steps.filter(step => step.type !== 'Login') : lobby.steps;
  const steps = [{type:'Wait', seconds:3}];
  if (auth !== 'microsoft') steps.unshift({type:'Login'});
  if (lobby.enabled) steps.push({type:'Destination', server:'Survival'});
  return steps;
}

function validateSteps(steps) {
  if (!Array.isArray(steps) || steps.length > 9) throw Error('Susunan node lobi tidak valid.');
  const order = ['Login','Wait','Command','Hotbar','Open menu','Click slot','Destination','World change','Inventory'];
  const types = steps.map(step=>step?.type);
  if (types.includes('Open menu')!==types.includes('Click slot') ||
      (types.includes('Click slot') && types.includes('Destination'))) {
    throw Error('Pilih Tujuan otomatis atau pasangkan Buka menu dan Klik slot.');
  }
  if (types.includes('World change') && !types.includes('Click slot') && !types.includes('Destination') && !types.includes('Command')) {
    throw Error('Tambahkan tujuan, perintah, atau klik slot sebelum menunggu dunia.');
  }
  let last = -1;
  return steps.map(step => {
    const index = order.indexOf(step?.type);
    if (index <= last) throw Error('Urutkan node Login, Jeda, lalu Tujuan tanpa duplikat.');
    last = index;
    if (step.type === 'Login') return {type:'Login'};
    if (step.type === 'Wait') {
      if (!Number.isInteger(step.seconds) || step.seconds < 1 || step.seconds > 60) {
        throw Error('Jeda harus 1 sampai 60 detik.');
      }
      return {type:'Wait', seconds:step.seconds};
    }
    if (step.type==='Command') {
      if (typeof step.text!=='string' || !/^\/[a-z0-9_-]+(?: [a-z0-9_.-]+){0,4}$/i.test(step.text) ||
          /^\/(?:l|login|reg|register|changepassword|password|auth|pay|sell|drop)\b/i.test(step.text)) throw Error('Perintah lobi tidak valid. Gunakan node Login untuk password.');
      return {type:step.type,text:step.text};
    }
    if (step.type==='Hotbar' || step.type==='Click slot') {
      if (!Number.isInteger(step.slot) || step.slot<0 || step.slot>(step.type==='Hotbar'?8:53)) throw Error('Nomor slot tidak valid.');
      return {type:step.type,slot:step.slot};
    }
    if (step.type==='Inventory') {
      if (typeof step.item!=='string' || !/^[a-z0-9_]{1,64}$/.test(step.item)) throw Error('Isi ID item konfirmasi.');
      return {type:step.type,item:step.item};
    }
    if (step.type==='Open menu' || step.type==='World change') return {type:step.type};
    if (!['Survival','Acid'].includes(step.server)) throw Error('Tujuan lobi tidak tersedia.');
    return {type:'Destination', server:step.server};
  });
}

module.exports = {lobbySteps, validateSteps};
