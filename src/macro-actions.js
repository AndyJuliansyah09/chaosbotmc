'use strict';

const {on,once} = require('node:events');
const {setTimeout:sleep} = require('node:timers/promises');
const {Vec3} = require('vec3');
const {closestEntity} = require('./macro-nearby');
const {dimension} = require('./macro-world-events');
const {placeBlock,validatePlace} = require('./macro-place');

const inputActions = new Map([
  ['Sneak once','sneak'],['Hold sneak','sneak'],['Release sneak','sneak'],
  ['Jump once','jump'],['Hold jump','jump'],['Release jump','jump'],
]);
const playerActions = new Set(['Look','Look at entity','Look at block','Look at variable','Move','Walk to','Place block','Right click once',
  'Hold right click','Release right click',...inputActions.keys()]);
const directionKeys = new Map([['Forward','forward'],['Back','back'],['Left','left'],['Right','right']]);
const radians = Math.PI/180;
const air = new Set(['air','cave_air','void_air']);
const within = (value,min,max) => Number.isFinite(value) && value >= min && value <= max;
const coords = values => values.length === 3 && values.every(value => within(value,-30_000_000,30_000_000));
const shortText = value => typeof value === 'string' && !!value.trim() && value.length <= 64;
const dimensionId = /^(?:[a-z0-9_.-]+:)?[a-z0-9_/.-]+$/i;
const coordinateText = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
const integerCoordinates = /^[+-]?\d+\s+[+-]?\d+\s+[+-]?\d+$/;

function clickPosition(target) {
  if (target == null || (typeof target === 'string' && !target.trim())) return null;
  if (typeof target !== 'string' || target.length > 100 || !integerCoordinates.test(target.trim())) {
    throw Error('Right click once · isi koordinat X Y Z atau kosongkan untuk memakai item.');
  }
  const values = target.trim().split(/\s+/).map(Number);
  if (!coords(values)) throw Error('Right click once · koordinat di luar batas.');
  return new Vec3(...values);
}

function validatePlayerAction(type,config) {
  switch (type) {
    case 'Place block':
      return validatePlace(config);
    case 'Look':
      if (within(config.yaw,-360,360) && within(config.pitch,-90,90)) return;
      throw Error('Look · isi yaw −360 hingga 360 dan pitch −90 hingga 90 derajat.');
    case 'Look at entity':
      if (shortText(config.entity) && within(config.radius,1,128)) return;
      throw Error('Look at entity · isi ID atau nama entitas dan radius 1–128 blok.');
    case 'Look at block':
      if (coords([config.x,config.y,config.z]) && [config.x,config.y,config.z].every(Number.isInteger) &&
          (config.world == null || (typeof config.world === 'string' && config.world.length <= 128 &&
            (!config.world.trim() || dimensionId.test(config.world.trim()))))) return;
      throw Error('Look at block · isi koordinat blok bulat dan ID dimensi yang valid.');
    case 'Look at variable':
      if (typeof config.variable === 'string' && /^[a-zA-Z_]\w{0,63}$/.test(config.variable)) return;
      throw Error('Look at variable · isi nama variabel.');
    case 'Sneak once':
      if (within(config.seconds,1,30)) return;
      throw Error('Sneak once · isi durasi 1–30 detik.');
    case 'Hold sneak':
    case 'Hold jump':
      if (within(config.maxHold,1,30)) return;
      throw Error(type+' · isi batas tahan 1–30 detik.');
    case 'Jump once':
      if (within(config.timeout,1,30)) return;
      throw Error('Jump once · isi timeout 1–30 detik.');
    case 'Move':
      if (directionKeys.has(config.direction) && within(config.seconds,1,30) &&
          (config.mode === 'Walk' || (config.mode === 'Sprint' && config.direction === 'Forward'))) return;
      throw Error('Move · pilih arah dan durasi 1–30 detik. Sprint memerlukan arah Forward.');
    case 'Walk to':
      if (coords([config.x,config.y,config.z]) && within(config.tolerance,.2,8) && within(config.timeout,1,120) &&
          (config.world == null || (typeof config.world==='string' && config.world.length<=128 &&
            (!config.world.trim() || dimensionId.test(config.world.trim()))))) return;
      throw Error('Walk to · periksa tujuan, dimensi, toleransi 0,2–8 blok dan timeout 1–120 detik.');
    case 'Right click once':
      if (!['Main hand','Off hand'].includes(config.hand)) throw Error('Right click once · pilih tangan.');
      if (clickPosition(config.target) && config.hand === 'Off hand') {
        throw Error('Right click once · klik blok memerlukan Main hand.');
      }
      return;
    case 'Hold right click':
      if (['Main hand','Off hand'].includes(config.hand) && within(config.maxHold,1,60)) return;
      throw Error('Hold right click · pilih tangan dan batas tahan 1–60 detik.');
  }
}

function variablePosition(vars,name) {
  if (!vars.has(name)) throw Error('Variabel belum diisi · '+name);
  const value = vars.get(name);
  let values = [];
  if (value && typeof value === 'object') values = [value.x,value.y,value.z];
  else if (typeof value === 'string' && value.length <= 128) {
    const parts = value.trim().split(/\s+/);
    if (parts.every(part=>coordinateText.test(part))) values = parts.map(Number);
  }
  if (!coords(values)) throw Error('Look at variable · '+name+' harus berisi koordinat X Y Z.');
  return new Vec3(...values);
}

function aimPoint(type,config,client,vars) {
  if (type === 'Look at variable') return variablePosition(vars,config.variable);
  if (type === 'Look at entity') {
    const target = closestEntity(client,config.entity,config.radius);
    if (!target) throw Error('Look at entity · target tidak ditemukan dalam radius.');
    return target.position.offset(0,(target.height ?? 0)/2,0);
  }
  if (config.world?.trim() && dimension(config.world) !== dimension(client.game?.dimension)) {
    throw Error('Look at block · dimensi bot tidak cocok.');
  }
  const position = new Vec3(config.x,config.y,config.z);
  const block = client.blockAt(position);
  if (!block || air.has(block.name)) throw Error('Look at block · blok target kosong atau belum dimuat.');
  return position.offset(.5,.5,.5);
}

async function aim(type,config,client,vars,signal,check) {
  let yaw = Math.PI-config.yaw*radians;
  let pitch = -config.pitch*radians;
  if (type !== 'Look') {
    const delta = aimPoint(type,config,client,vars).minus(client.entity.position.offset(0,client.entity.eyeHeight ?? 1.62,0));
    const horizontal = Math.hypot(delta.x,delta.z);
    if (!horizontal && !delta.y) return;
    yaw = horizontal === 0 ? client.entity.yaw : Math.atan2(-delta.x,-delta.z);
    pitch = Math.atan2(delta.y,horizontal);
  }
  const difference = yaw-client.entity.yaw;
  const turn = Math.atan2(Math.sin(difference),Math.cos(difference));
  // Mineflayer rounds changes to 0.15°. Smaller changes will not produce a rotation.
  if (Math.abs(turn) < .075*radians && Math.abs(pitch-client.entity.pitch) < .075*radians) return;
  if (!client.blockAt(client.entity.position)) throw Error(type+' · chunk bot belum dimuat.');
  const limit = AbortSignal.any([signal,AbortSignal.timeout(2500)]);
  try {
    const moved = once(client,'move',{signal:limit});
    await Promise.all([moved,client.look(client.entity.yaw+turn,pitch,true)]);
    check();
  } catch (error) {
    if (limit.aborted && !signal.aborted) throw Error(type+' · timeout menunggu pembaruan arah pandang.');
    throw error;
  }
}

function createControlRun(client,controller) {
  const {signal} = controller;
  const held = new Map();
  function release(key) {
    if (!held.has(key)) return;
    clearTimeout(held.get(key));
    held.delete(key);
    if (key === 'jump') client.jumpQueued = false;
    if (key === 'useItem') {
      // Mineflayer can clear usingHeldItem on a slot update before releasing it on the wire.
      client.deactivateItem();
    } else client.setControlState(key,false);
  }
  function releaseAll() {
    let failure;
    for (const key of held.keys()) {
      try { release(key); }
      catch (error) { failure ??= error; }
    }
    if (failure) throw failure;
  }
  function onAbort() {
    // Mineflayer updates the local key state before writing to the connection.
    // A closing connection must not turn an abort listener into an uncaught error.
    try { releaseAll(); } catch {}
  }
  function windowOpened() {
    if (held.size) controller.abort('Menu terbuka saat input ditahan.');
  }
  signal.addEventListener('abort',onAbort,{once:true});
  function corrected() {
    if (['forward','back','left','right'].some(key=>held.has(key))) controller.abort('Posisi bot dikoreksi server saat bergerak.');
  }
  client.on('macroTeleport',corrected);
  client.on('windowOpen',windowOpened);
  function assertFree(key,type) {
    const busy = key === 'useItem' ? client.usingHeldItem : client.getControlState(key);
    if (held.has(key) || busy || (key === 'jump' && client.jumpQueued)) {
      throw Error(type+' · input '+key+' sudah digunakan.');
    }
  }
  function start(key,type,maxHold,offHand = false) {
    signal.throwIfAborted();
    assertFree(key,type);
    const timer = maxHold ? setTimeout(()=>{
      try { release(key); }
      catch (error) { controller.abort(type+' · gagal melepas input: '+error.message); }
    },maxHold*1000) : null;
    held.set(key,timer);
    try {
      if (key === 'useItem') client.activateItem(offHand);
      else client.setControlState(key,true);
    } catch (error) {
      release(key);
      throw error;
    }
  }
  return {assertFree,start,release,releaseAll,isHeld:()=>held.size>0,isUsingItem:()=>held.has('useItem'),dispose() {
    signal.removeEventListener('abort',onAbort);
    client.removeListener('macroTeleport',corrected);
    client.removeListener('windowOpen',windowOpened);
    releaseAll();
  }};
}

function checkJump(client,type) {
  if (!client.physicsEnabled) throw Error(type+' · physics bot harus aktif.');
  if (client.entity.isInWater || client.entity.isInLava) throw Error(type+' · bot berada di dalam cairan.');
}

async function untilPhysics(client,signal,check,condition) {
  signal.throwIfAborted();
  check();
  if (condition()) return;
  for await (const _ of on(client,'physicsTick',{signal})) {
    signal.throwIfAborted();
    check();
    if (condition()) return;
  }
}

async function jumpOnce(config,client,controls,signal,beforeAction,check) {
  const limit = AbortSignal.any([signal,AbortSignal.timeout(Math.ceil(config.timeout*1000))]);
  const checkReady = () => {
    check();
    checkJump(client,'Jump once');
    if (client.currentWindow || client.targetDigBlock) throw Error('Jump once · kontrol bot sedang digunakan.');
  };
  try {
    controls.assertFree('jump','Jump once');
    await untilPhysics(client,limit,checkReady,()=>client.entity.onGround && client.jumpTicks === 0);
    beforeAction();
    const y = client.entity.position.y;
    controls.start('jump','Jump once');
    try {
      await untilPhysics(client,limit,checkReady,()=>!client.entity.onGround && client.entity.position.y > y+.02);
    } finally {
      controls.release('jump');
    }
  } catch (error) {
    if (limit.aborted && !signal.aborted) throw Error('Jump once · timeout menunggu lompatan.');
    throw error;
  }
}

async function move(config,client,controls,signal,beforeAction,check) {
  if (!client.physicsEnabled) throw Error('Move · physics bot harus aktif.');
  if (!client.blockAt(client.entity.position)) throw Error('Move · chunk bot belum dimuat.');
  if (['forward','back','left','right','sprint'].some(key=>client.getControlState(key))) {
    throw Error('Move · input gerak sudah digunakan.');
  }
  const keys = [directionKeys.get(config.direction)];
  if (config.mode === 'Sprint') keys.push('sprint');
  const yaw=client.entity.yaw+({Forward:0,Back:Math.PI,Left:Math.PI/2,Right:-Math.PI/2})[config.direction];
  const dx=-Math.sin(yaw), dz=-Math.cos(yaw);
  let last=client.entity.position.clone();
  let progress=performance.now();
  function checkPath() {
    check();
    const pos=client.entity.position;
    if (!client.physicsEnabled || client.entity.isInWater || client.entity.isInLava) throw Error('Move · jalur tidak aman.');
    const ahead=pos.offset(dx*.85,0,dz*.85);
    if (client.entity.onGround && client.blockAt(ahead.offset(0,-.25,0))?.boundingBox!=='block') {
      throw Error('Move · tepi jalur atau chunk belum dimuat.');
    }
    const distance=(pos.x-last.x)*dx+(pos.z-last.z)*dz;
    if (distance>.05) {
      last=pos.clone();
      progress=performance.now();
    } else if (performance.now()-progress>=750) {
      throw Error('Move · bot terhalang atau tidak bergerak.');
    }
  }
  checkPath();
  beforeAction();
  try {
    for (const key of keys) controls.start(key,'Move');
    const end=performance.now()+config.seconds*1000;
    while (performance.now()<end) {
      await sleep(Math.max(1,Math.min(50,end-performance.now())),null,{signal});
      checkPath();
    }
  } finally {
    for (const key of keys.reverse()) controls.release(key);
  }
  check();
}

async function walkTo(config,client,controls,signal,beforeAction,check) {
  const target=new Vec3(config.x,config.y,config.z);
  const origin=client.entity.position;
  if (target.distanceTo(origin)>64) throw Error('Walk to · tujuan maksimum 64 blok.');
  if (config.world?.trim() && dimension(config.world)!==dimension(client.game?.dimension)) {
    throw Error('Walk to · dimensi bot tidak cocok.');
  }
  if (!client.physicsEnabled) throw Error('Walk to · physics bot harus aktif.');
  if (origin.distanceTo(target)<=config.tolerance) return;
  if (['forward','back','left','right','sprint','jump'].some(key=>client.getControlState(key))) {
    throw Error('Walk to · input gerak sudah digunakan.');
  }
  const limit=AbortSignal.any([signal,AbortSignal.timeout(Math.ceil(config.timeout*1000))]);
  let nearest=origin.distanceTo(target);
  let lastProgress=Date.now();
  async function steer() {
    limit.throwIfAborted();
    check();
    if (!client.physicsEnabled || client.entity.isInWater || client.entity.isInLava) throw Error('Walk to · jalur tidak bisa dilalui.');
    const pos=client.entity.position;
    const delta=target.minus(pos);
    const distance=delta.norm();
    if (distance<=config.tolerance) return true;
    const horizontal=Math.hypot(delta.x,delta.z);
    if (horizontal<.05) throw Error('Walk to · perbedaan tinggi tidak bisa dilalui.');
    const ahead=pos.offset(.65*delta.x/horizontal,0,.65*delta.z/horizontal);
    const ground=client.blockAt(ahead.offset(0,-.25,0));
    if (!ground || ground.boundingBox!=='block') throw Error('Walk to · jalur depan kosong atau chunk belum dimuat.');
    if (distance<nearest-.04) {
      nearest=distance;
      lastProgress=Date.now();
    } else if (Date.now()-lastProgress>1400) {
      throw Error('Walk to · bot terhalang dan tidak mendekati tujuan.');
    }
    await client.look(Math.atan2(-delta.x,-delta.z),client.entity.pitch,true);
    return false;
  }
  try {
    beforeAction(false);
    if (await steer()) return;
    beforeAction();
    controls.start('forward','Walk to');
    for await (const _ of on(client,'physicsTick',{signal:limit})) {
      if (await steer()) return;
    }
  } catch (error) {
    if (limit.aborted && !signal.aborted) throw Error('Walk to · timeout sebelum mencapai tujuan.');
    throw error;
  } finally {
    controls.release('forward');
  }
}

function clickableBlock(client,position) {
  const block = client.blockAt(position);
  if (!block || air.has(block.name)) throw Error('Right click once · blok target kosong atau belum dimuat.');
  const eye = client.entity.position.offset(0,client.entity.eyeHeight ?? 1.62,0);
  const delta = position.offset(.5,.5,.5).minus(eye);
  const distance = delta.norm();
  if (!distance || distance>5) throw Error('Right click once · blok di luar jangkauan.');
  let intersection;
  // Signs have no collision shape. Model only the explicit target as a unit cube in that case.
  const hit = client.world.raycast(eye,delta.unit(),distance+.01,(candidate,ray)=>{
    const shapes = candidate.position.equals(position) && !candidate.shapes.length
      ? [[0,0,0,1,1,1]] : candidate.shapes;
    intersection = ray.intersect(shapes,candidate.position);
    return !!intersection;
  });
  if (!hit?.position.equals(position)) throw Error('Right click once · blok target terhalang.');
  return {block,intersection};
}

async function rightClickOnce(config,client,controls,signal,beforeAction,check) {
  const position = clickPosition(config.target);
  if (position) {
    const original = clickableBlock(client,position).block;
    if (!client.supportFeature('blockPlaceHasInsideBlock')) {
      throw Error('Right click once · format klik blok versi Minecraft ini belum didukung.');
    }
    beforeAction(false);
    const max = AbortSignal.any([signal,AbortSignal.timeout(2500)]);
    try {
      const moved = once(client,'move',{signal:max});
      await Promise.all([moved,client.lookAt(position.offset(.5,.5,.5),true)]);
    } catch (error) {
      if (max.aborted && !signal.aborted) throw Error('Right click once · timeout menunggu arah pandang.');
      throw error;
    }
    check();
    if (client.currentWindow || client.targetDigBlock) throw Error('Right click once · kontrol bot sedang digunakan.');
    const {block,intersection} = clickableBlock(client,position);
    if (block.stateId !== original.stateId) throw Error('Right click once · blok target berubah sebelum klik.');
    if (!Number.isInteger(intersection.face) || intersection.face < 0 || intersection.face > 5) {
      throw Error('Right click once · sisi blok tidak dapat ditentukan.');
    }
    const cursor = intersection.pos.minus(position);
    beforeAction();
    // Use the same packet as Mineflayer, with no second asynchronous rotation after the final guard.
    client._client.write('block_place',{
      location:block.position,direction:intersection.face,hand:0,
      cursorX:cursor.x,cursorY:cursor.y,cursorZ:cursor.z,insideBlock:false,sequence:0,worldBorderHit:false,
    });
    client.swingArm();
    return;
  }
  const offHand = config.hand === 'Off hand';
  if (offHand && client.supportFeature('doesntHaveOffHandSlot')) throw Error('Right click once · versi ini tidak mendukung Off hand.');
  beforeAction();
  controls.start('useItem','Right click once',null,offHand);
  try {
    await sleep(70,null,{signal});
  } finally {
    controls.release('useItem');
  }
  check();
}

async function runPlayerAction(type,config,client,vars,controls,signal,beforeAction,check) {
  if (type === 'Release right click') {
    controls.release('useItem');
    return;
  }
  const key = inputActions.get(type);
  if (type.startsWith('Release ')) {
    controls.release(key);
    return;
  }
  if (client.currentWindow) throw Error(type+' · tutup menu sebelum memakai kontrol bot.');
  if (client.targetDigBlock) throw Error(type+' · lepaskan klik kiri sebelum memakai kontrol bot.');
  if (type === 'Place block') {
    controls.assertFree('useItem',type);
    return placeBlock(client,config,signal,beforeAction,check);
  }
  if (type === 'Right click once') {
    controls.assertFree('useItem',type);
    return rightClickOnce(config,client,controls,signal,beforeAction,check);
  }
  if (type === 'Hold right click') {
    const offHand = config.hand === 'Off hand';
    if (offHand && client.supportFeature('doesntHaveOffHandSlot')) throw Error(type+' · versi ini tidak mendukung Off hand.');
    beforeAction();
    controls.start('useItem',type,config.maxHold,offHand);
    return;
  }
  if (type === 'Jump once') return jumpOnce(config,client,controls,signal,beforeAction,check);
  if (type === 'Move') return move(config,client,controls,signal,beforeAction,check);
  if (type === 'Walk to') return walkTo(config,client,controls,signal,beforeAction,check);
  if (key === 'jump') checkJump(client,type);
  beforeAction();
  if (!key) return aim(type,config,client,vars,signal,check);
  controls.start(key,type,type.startsWith('Hold ') ? config.maxHold : undefined);
  if (type !== 'Sneak once') return;
  try {
    await sleep(config.seconds*1000,null,{signal});
  } finally {
    controls.release(key);
  }
  check();
}

module.exports = {playerActions,validatePlayerAction,createControlRun,runPlayerAction};
