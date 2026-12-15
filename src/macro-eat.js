'use strict';

const {itemName,protectedItem} = require('./macro-items');
const {setTimeout:sleep} = require('node:timers/promises');
const excluded = new Set([
  'pufferfish','spider_eye','poisonous_potato','rotten_flesh','chicken',
  'chorus_fruit','suspicious_stew','golden_apple','enchanted_golden_apple',
]);
const eatActions=new Set(['Enable auto eat','Disable auto eat']);

function validateEat(type,config) {
  if (type==='Disable auto eat') return;
  if (!Number.isInteger(config.food) || config.food<1 || config.food>19 ||
      (config.foodItem!=null && (typeof config.foodItem!=='string' || config.foodItem.length>80 ||
        (config.foodItem.trim() && !/^(?:minecraft:)?[a-z0-9_]+$/i.test(config.foodItem.trim()))))) {
    throw Error('Enable auto eat · isi ambang lapar 1–19 dan Item ID makanan yang valid.');
  }
}

function selectFood(client,filter='') {
  const registry=client.registry?.foodsByName ?? {};
  const name=itemName(filter);
  const choices=client.inventory?.items().filter(item=>Object.hasOwn(registry,item.name) &&
    !excluded.has(item.name) && !protectedItem(item) && (!name || item.name===name)) ?? [];
  choices.sort((a,b)=>registry[b.name].foodPoints-registry[a.name].foodPoints);
  return choices.find(item=>item.slot>=client.QUICK_BAR_START) ?? choices[0];
}

function allowedFood(client,name) {
  return Object.hasOwn(client.registry?.foodsByName ?? {},name) && !excluded.has(name);
}

async function prepareFood(client,food,signal,eligible) {
  if (client.heldItem===food) return;
  const start=client.QUICK_BAR_START;
  if (food.slot>=start) {
    client.setQuickBarSlot(food.slot-start);
    return;
  }
  const inv=client.inventory;
  const source=food.slot;
  if (source<inv.inventoryStart || inv.slots[source]!==food || inv.selectedItem || client.currentWindow) {
    throw Error('Slot makanan berubah atau inventory sedang digunakan.');
  }
  // One number-key swap leaves the cursor clear even when the bag is full.
  // Do not shift the active slot, tools, custom gear or any other consumable.
  let target=inv.firstEmptySlotRange(start,start+9);
  if (target==null) {
    target=inv.slots.findIndex((item,i)=>i>=start && i<start+9 && i!==start+client.quickBarSlot &&
      item && !protectedItem(item) && Object.hasOwn(client.registry.blocksByName,item.name) &&
      !Object.hasOwn(client.registry.foodsByName,item.name) && item.stackSize>1);
    if (target<0) throw Error('Sediakan satu slot hotbar kosong atau makanan di hotbar.');
  }
  const old=inv.slots[target];
  const oldSlot=client.quickBarSlot;
  const expectedCount=food.count;
  await client.clickWindow(source,target-start,2);
  await sleep(100,null,{signal});
  if (!eligible() || client.inventory!==inv || client.quickBarSlot!==oldSlot || inv.selectedItem ||
      inv.slots[target]?.name!==food.name || inv.slots[target]?.count!==expectedCount || protectedItem(inv.slots[target]) ||
      inv.slots[source]?.name!==old?.name || inv.slots[source]?.count!==old?.count || protectedItem(inv.slots[source])) {
    throw Error('Pertukaran makanan dengan hotbar belum sesuai.');
  }
  client.setQuickBarSlot(target-start);
}

async function eat(client,food,signal,eligible) {
  const previousSlot=client.quickBarSlot;
  const previousItem=client.heldItem;
  let using=false;
  function release() {
    if (!using) return;
    using=false;
    try { client.deactivateItem(); } catch {}
  }
  signal.addEventListener('abort',release,{once:true});
  try {
    signal.throwIfAborted();
    if (!eligible()) return;
    await prepareFood(client,food,signal,eligible);
    signal.throwIfAborted();
    if (!eligible() || client.heldItem?.name!==food.name || protectedItem(client.heldItem)) return;
    const hunger=client.food;
    using=true;
    await client.consume();
    const deadline=performance.now()+1200;
    while (client.food<=hunger && performance.now()<deadline) await sleep(40,null,{signal});
    if (client.food<=hunger) throw Error('Server belum mengonfirmasi perubahan rasa lapar.');
  } finally {
    if (client.usingHeldItem) release();
    signal.removeEventListener('abort',release);
    if (!signal.aborted && !client.currentWindow && Number.isInteger(previousSlot) &&
        client.quickBarSlot!==previousSlot && client.inventory.slots[client.QUICK_BAR_START+previousSlot]?.name===previousItem?.name) {
      client.setQuickBarSlot(previousSlot);
    }
  }
}

module.exports = {eatActions,validateEat,selectFood,allowedFood,eat};
