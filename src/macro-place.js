'use strict';

const {Vec3} = require('vec3');
const {setTimeout:sleep} = require('node:timers/promises');
const {dimension} = require('./macro-world-events');
const {itemName,protectedItem} = require('./macro-items');

const faces = [new Vec3(0,-1,0), new Vec3(0,1,0), new Vec3(0,0,-1),
  new Vec3(0,0,1), new Vec3(-1,0,0), new Vec3(1,0,0)];
const air = new Set(['air','cave_air','void_air']);

function validatePlace({x,y,z,world,item,timeout}) {
  if (![x,y,z].every(n=>Number.isInteger(n) && Math.abs(n)<=30000000) ||
      (world!=null && (typeof world!=='string' || world.length>128 ||
        (world.trim() && !/^(?:[a-z0-9_.-]+:)?[a-z0-9_/.-]+$/i.test(world.trim())))) ||
      typeof item!=='string' || !/^(?:minecraft:)?[a-z0-9_]+$/i.test(item.trim()) ||
      !Number.isFinite(timeout) || timeout<1 || timeout>30) {
    throw Error('Place block · isi koordinat tujuan bulat, ID blok dan timeout 1–30 detik.');
  }
}

function findSupport(client,target) {
  const eye = client.entity.position.offset(0,client.entity.eyeHeight ?? 1.62,0);
  for (const face of [1,2,3,4,5,0]) {
    const normal = faces[face];
    const position = target.minus(normal);
    const support = client.blockAt(position);
    if (support?.boundingBox!=='block') continue;
    const center = position.offset(.5,.5,.5).plus(normal.scaled(.5));
    const delta = center.minus(eye);
    if (delta.norm()>4.5 || delta.norm()===0) continue;
    const hit = client.world.raycast(eye,delta.unit(),delta.norm()+.01);
    if (hit?.position.equals(position) && hit.face===face) {
      return {position,face,point:hit.intersect,state:support.stateId};
    }
  }
  throw Error('Place block · sisi penopang tidak terlihat atau di luar jangkauan.');
}

async function placeBlock(client,config,signal,beforeAction,check) {
  const target = new Vec3(config.x,config.y,config.z);
  const name = itemName(config.item);
  const slot = client.quickBarSlot;
  const count = client.heldItem?.count;
  if (!client.supportFeature('blockPlaceHasInsideBlock') || !client.registry.blocksByName[name] || air.has(name)) {
    throw Error('Place block · ID blok atau protokol tidak didukung.');
  }
  function ready() {
    beforeAction(false);
    if (config.world?.trim() && dimension(config.world)!==dimension(client.game.dimension)) {
      throw Error('Place block · dimensi tidak cocok.');
    }
    if (client.currentWindow || client.targetDigBlock || client.usingHeldItem || client.inventory.selectedItem ||
        slot!==client.quickBarSlot || client.heldItem?.name!==name || count!==client.heldItem.count ||
        protectedItem(client.heldItem)) {
      throw Error('Place block · pegang blok biasa yang cocok dan tutup menu.');
    }
    if (!air.has(client.blockAt(target)?.name)) throw Error('Place block · tujuan terisi atau belum dimuat.');
    const pos = client.entity.position;
    if (Math.abs(pos.x-target.x-.5)<.8 && Math.abs(pos.z-target.z-.5)<.8 &&
        pos.y<target.y+1 && pos.y+1.8>target.y) throw Error('Place block · posisi bot menghalangi tujuan.');
    return findSupport(client,target);
  }
  const first = ready();
  await client.lookAt(first.point,true);
  const support = ready();
  if (!first.position.equals(support.position) || first.face!==support.face || first.state!==support.state) {
    throw Error('Place block · penopang berubah.');
  }
  const cursor = support.point.minus(support.position);
  let confirmed = false;
  function changed(position,block) {
    if (position.equals(target)) confirmed = block===name;
  }
  client.on('macroServerBlock',changed);
  try {
    beforeAction();
    client._client.write('block_place',{
      location:support.position,direction:support.face,hand:0,
      cursorX:cursor.x,cursorY:cursor.y,cursorZ:cursor.z,insideBlock:false,sequence:0,worldBorderHit:false,
    });
    client.swingArm();
    const deadline = performance.now()+config.timeout*1000;
    while (performance.now()<deadline) {
      check();
      if (client.currentWindow || client.quickBarSlot!==slot) throw Error('Place block · kontrol berubah.');
      const held = client.heldItem;
      const spent = count===1 ? !held : held?.name===name && held.count===count-1 && !protectedItem(held);
      if (confirmed && client.blockAt(target)?.name===name && (spent || client.game.gameMode==='creative')) return;
      await sleep(30,null,{signal});
    }
    throw Error('Place block · perubahan blok dan stok belum dikonfirmasi. Klik tidak diulang.');
  } finally {
    client.removeListener('macroServerBlock',changed);
  }
}

module.exports = {placeBlock,validatePlace};
