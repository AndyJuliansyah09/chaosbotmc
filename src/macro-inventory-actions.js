'use strict';

const {setTimeout:sleep} = require('node:timers/promises');
const {performance} = require('node:perf_hooks');
const {isDeepStrictEqual} = require('node:util');
const {Vec3} = require('vec3');
const {itemName,protectedItem,matchesItem} = require('./macro-items');
const {sinceDig} = require('./macro-gui');

const inventoryActions = new Set(['Swap hands','Drop','Drop all','Use inventory']);
const itemId = value => typeof value === 'string' && value.length<=80 && /^(?:minecraft:)?[a-z0-9_]+$/i.test(value.trim());

function validateInventoryAction(type,config) {
  if (type === 'Use inventory') {
    const validSlot = value=>Number.isInteger(value) && value>=0 && value<=127;
    if (!validSlot(config.slot) || !itemId(config.item) ||
        !['Left click','Right click','Shift click'].includes(config.click) ||
        (config.click!=='Shift click' && (!validSlot(config.destination) || config.destination===config.slot))) {
      throw Error('Use inventory · periksa slot sumber, Item ID, jenis klik dan slot tujuan.');
    }
    return;
  }
  if (type === 'Swap hands') {
    if (config.item == null || (typeof config.item === 'string' && !config.item.trim()) || itemId(config.item)) return;
    throw Error('Swap hands · periksa Item ID tangan utama.');
  }
  if (type === 'Drop') {
    if (itemId(config.item) && Number.isInteger(config.amount) && config.amount>=1 && config.amount<=64) return;
    throw Error('Drop · isi Item ID dan jumlah 1–64.');
  }
  if (config.dropMode === 'All inventory' || (config.dropMode === 'Matching item' && itemId(config.item))) return;
  throw Error('Drop all · pilih cakupan dan isi Item ID untuk Matching item.');
}

function itemData(item) {
  if (!item) return null;
  return {type:item.type,name:item.name,metadata:item.metadata,nbt:item.nbt,components:item.components,
    removedComponents:item.removedComponents,durabilityUsed:item.durabilityUsed,count:item.count};
}

function snapshot(item) {
  return structuredClone(itemData(item));
}

function assertInventory(type,client,inventory,allowCursor=false) {
  if (client.currentWindow || client.inventory !== inventory) throw Error(type+' · tutup menu untuk memakai inventory bot.');
  if (!allowCursor && inventory.selectedItem) throw Error(type+' · kursor inventory masih memegang item.');
  if (client.targetDigBlock || client.usingHeldItem) throw Error(type+' · lepaskan klik yang sedang ditahan.');
}

async function swapHands(config,client,inventory,signal,check,beforeAction) {
  if (client.supportFeature('doesntHaveOffHandSlot') || !client.getEquipmentDestSlot) {
    throw Error('Swap hands · versi Minecraft ini tidak mendukung Off hand.');
  }
  const hand = client.getEquipmentDestSlot('hand');
  const offhand = client.getEquipmentDestSlot('off-hand');
  if (![hand,offhand].every(slot=>Number.isInteger(slot) && slot>=0 && slot<inventory.slots.length) || hand===offhand) {
    throw Error('Swap hands · slot tangan tidak tersedia.');
  }
  const main = snapshot(inventory.slots[hand]);
  const off = snapshot(inventory.slots[offhand]);
  if ((config.item?.trim() || config.customName?.trim() || String(config.modelData ?? '')) && !matchesItem(main,config)) {
    throw Error('Swap hands · item di tangan utama tidak cocok.');
  }
  if (isDeepStrictEqual(main,off)) return;
  beforeAction();
  client._client.write('block_dig',{status:6,location:new Vec3(0,0,0),face:0,sequence:0});
  const deadline = performance.now()+2500;
  while (performance.now()<deadline) {
    check();
    assertInventory('Swap hands',client,inventory);
    if (client.getEquipmentDestSlot('hand')!==hand) throw Error('Swap hands · slot hotbar berubah saat menunggu konfirmasi.');
    if (isDeepStrictEqual(itemData(inventory.slots[hand]),off) &&
        isDeepStrictEqual(itemData(inventory.slots[offhand]),main)) return;
    await sleep(35,null,{signal});
  }
  throw Error('Swap hands · pertukaran belum dikonfirmasi. Periksa inventory sebelum mengulang.');
}

function dropPlan(type,config,inventory) {
  const all = type === 'Drop all' && config.dropMode === 'All inventory';
  const wanted = type === 'Drop' ? config.amount : Infinity;
  const name = all ? null : itemName(config.item);
  const plan = [];
  let total=0;
  let skipped=0;
  for (let slot=inventory.inventoryStart;slot<inventory.inventoryEnd && total<wanted;slot++) {
    const item=inventory.slots[slot];
    if (!item || (name && item.name!==name) || !Number.isInteger(item.count) || item.count<=0) continue;
    if (protectedItem(item)) {
      skipped+=item.count;
      continue;
    }
    const count=Math.min(item.count,wanted-total);
    total+=count;
    plan.push({slot,count,original:snapshot(item)});
  }
  if (total<wanted && type==='Drop') throw Error('Drop · jumlah item tidak mencukupi.');
  return {plan,skipped};
}

async function drop(type,config,client,inventory,signal,check,beforeAction,log) {
  const {plan,skipped}=dropPlan(type,config,inventory);
  if (skipped) log('Item dengan metadata dilindungi · '+skipped+' dilewati.');
  let sent=0;
  try {
    for (const {slot,count,original} of plan) {
      const whole=count===original.count;
      for (let removal=0;removal<count;removal+=whole?count:1) {
        // Pre-wait before clickWindow can yield internally. A menu opening during
        // this delay must never turn a player-slot click into a container click.
        const delay=slot>=client.QUICK_BAR_START ? 550-sinceDig(client) : 0;
        if (delay>0) await sleep(delay,null,{signal});
        check();
        assertInventory(type,client,inventory);
        if (slot>=client.QUICK_BAR_START && sinceDig(client)<500) throw Error(type+' · bot masih menggali.');
        if (!isDeepStrictEqual(itemData(inventory.slots[slot]),{...original,count:original.count-removal})) {
          throw Error(type+' · isi slot berubah sejak rencana drop dibuat.');
        }
        beforeAction();
        await client.clickWindow(slot,whole?1:0,4);
        sent+=whole?count:1;
        // Yield between clicks so Stop, menu and authoritative slot updates can be observed.
        await sleep(75,null,{signal});
        check();
        assertInventory(type,client,inventory);
        const remaining=original.count-removal-(whole?count:1);
        const expected=remaining ? {...original,count:remaining} : null;
        if (!isDeepStrictEqual(itemData(inventory.slots[slot]),expected)) {
          throw Error(type+' · hasil drop berbeda dari rencana. Periksa inventory sebelum mengulang.');
        }
      }
    }
  } finally {
    if (sent) log('Permintaan drop dikirim · '+sent+' item.');
  }
}

async function useInventory(config,client,inventory,signal,check,beforeAction,log,canRestore) {
  const {slot,destination,click}=config;
  const inBag=index=>index>=inventory.inventoryStart && index<inventory.inventoryEnd;
  if (!inBag(slot) || (click!=='Shift click' && !inBag(destination))) {
    throw Error('Use inventory · slot harus berada di tas atau hotbar.');
  }
  const original=snapshot(inventory.slots[slot]);
  if (!matchesItem(original,config,true)) throw Error('Use inventory · item slot sumber tidak cocok.');
  if (click!=='Shift click' && inventory.slots[destination]) throw Error('Use inventory · slot tujuan harus kosong.');
  async function clickChecked(index,button,mode,verify) {
    const delay=index>=client.QUICK_BAR_START ? 550-sinceDig(client) : 0;
    if (delay>0) await sleep(delay,null,{signal});
    check();
    assertInventory('Use inventory',client,inventory,true);
    if (index>=client.QUICK_BAR_START && sinceDig(client)<500) throw Error('Use inventory · bot masih menggali.');
    if (!verify()) throw Error('Use inventory · slot atau kursor berubah.');
    beforeAction();
    await client.clickWindow(index,button,mode);
    await sleep(75,null,{signal});
    check();
    assertInventory('Use inventory',client,inventory,true);
  }
  const same=(item,expected)=>isDeepStrictEqual(itemData(item),expected);
  const sourceReady=()=>same(inventory.slots[slot],original) && !inventory.selectedItem;
  if (click==='Shift click') {
    await clickChecked(slot,0,1,sourceReady);
    if (same(inventory.slots[slot],original) || inventory.selectedItem) {
      throw Error('Use inventory · Shift click tidak memindahkan item.');
    }
    return;
  }
  const count=click==='Right click' ? 1 : original.count;
  const moving={...original,count};
  const remainder=count<original.count ? {...original,count:original.count-count} : null;
  let ownedCursor;
  try {
    await clickChecked(slot,0,0,()=>{
      if (!sourceReady() || inventory.slots[destination]) return false;
      ownedCursor=original;
      return true;
    });
    await clickChecked(destination,click==='Right click'?1:0,0,()=>{
      if (inventory.slots[slot] || inventory.slots[destination] || !same(inventory.selectedItem,original)) return false;
      ownedCursor=remainder;
      return true;
    });
    if (!same(inventory.slots[destination],moving) || !same(inventory.selectedItem,remainder)) {
      throw Error('Use inventory · hasil pindah item berbeda dari rencana.');
    }
    if (remainder) {
      await clickChecked(slot,0,0,()=>!inventory.slots[slot] && same(inventory.selectedItem,remainder));
      if (!same(inventory.slots[slot],remainder) || inventory.selectedItem) {
        throw Error('Use inventory · sisa item belum kembali ke slot sumber.');
      }
    }
  } finally {
    if (inventory.selectedItem && ownedCursor) {
      const safe=()=>canRestore() && client.inventory===inventory && !client.currentWindow &&
        !client.targetDigBlock && !client.usingHeldItem && !inventory.slots[slot] &&
        same(inventory.selectedItem,ownedCursor) && (slot<client.QUICK_BAR_START || sinceDig(client)>=500);
      if (safe()) {
        try { await client.clickWindow(slot,0,0); }
        catch {}
      }
      if (inventory.selectedItem) log('Item masih di kursor inventory. Periksa sebelum mengulang.');
    } else if (inventory.selectedItem) log('Item masih di kursor inventory. Periksa sebelum mengulang.');
  }
}

async function runInventoryAction(type,config,client,signal,check,beforeAction,log,canRestore) {
  const inventory=client.inventory;
  if (!inventory) throw Error(type+' · inventory bot belum siap.');
  assertInventory(type,client,inventory);
  if (type==='Swap hands') return swapHands(config,client,inventory,signal,check,beforeAction);
  if (type==='Use inventory') return useInventory(config,client,inventory,signal,check,beforeAction,log,canRestore);
  return drop(type,config,client,inventory,signal,check,beforeAction,log);
}

module.exports = {inventoryActions,validateInventoryAction,runInventoryAction};
