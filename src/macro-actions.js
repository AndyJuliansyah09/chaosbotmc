'use strict';

const {on,once} = require('node:events');
const {setTimeout:sleep} = require('node:timers/promises');
const {Vec3} = require('vec3');
const {closestEntity} = require('./macro-nearby');
const {dimension} = require('./macro-world-events');

const inputActions = new Map([
  ['Sneak once','sneak'],['Hold sneak','sneak'],['Release sneak','sneak'],
  ['Jump once','jump'],['Hold jump','jump'],['Release jump','jump'],
]);
const playerActions = new Set(['Look','Look at entity','Look at block','Look at variable','Move',...inputActions.keys()]);
const directionKeys = new Map([['Forward','forward'],['Back','back'],['Left','left'],['Right','right']]);
const radians = Math.PI/180;
const air = new Set(['air','cave_air','void_air']);
const within = (value,min,max) => Number.isFinite(value) && value >= min && value <= max;
const coords = values => values.length === 3 && values.every(value => within(value,-30_000_000,30_000_000));
const shortText = value => typeof value === 'string' && !!value.trim() && value.length <= 64;
const dimensionId = /^(?:[a-z0-9_.-]+:)?[a-z0-9_/.-]+$/i;
const coordinateText = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

function validatePlayerAction(type,config) {
  switch (type) {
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
    client.setControlState(key,false);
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
  client.on('windowOpen',windowOpened);
  function assertFree(key,type) {
    if (held.has(key) || client.getControlState(key) || (key === 'jump' && client.jumpQueued)) {
      throw Error(type+' · input '+key+' sudah digunakan.');
    }
  }
  function start(key,type,maxHold) {
    signal.throwIfAborted();
    assertFree(key,type);
    const timer = maxHold ? setTimeout(()=>{
      try { release(key); }
      catch (error) { controller.abort(type+' · gagal melepas input: '+error.message); }
    },maxHold*1000) : null;
    held.set(key,timer);
    try {
      client.setControlState(key,true);
    } catch (error) {
      release(key);
      throw error;
    }
  }
  return {assertFree,start,release,releaseAll,isHeld:()=>held.size>0,dispose() {
    signal.removeEventListener('abort',onAbort);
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
  beforeAction();
  try {
    for (const key of keys) controls.start(key,'Move');
    await sleep(config.seconds*1000,null,{signal});
  } finally {
    for (const key of keys.reverse()) controls.release(key);
  }
  check();
}

async function runPlayerAction(type,config,client,vars,controls,signal,beforeAction,check) {
  const key = inputActions.get(type);
  if (type.startsWith('Release ')) {
    controls.release(key);
    return;
  }
  if (client.currentWindow) throw Error(type+' · tutup menu sebelum memakai kontrol bot.');
  if (client.targetDigBlock) throw Error(type+' · lepaskan klik kiri sebelum memakai kontrol bot.');
  if (type === 'Jump once') return jumpOnce(config,client,controls,signal,beforeAction,check);
  if (type === 'Move') return move(config,client,controls,signal,beforeAction,check);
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
