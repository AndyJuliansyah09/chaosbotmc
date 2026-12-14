'use strict';

const {itemName} = require('./macro-inventory-events');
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
  return client.inventory?.items().filter(item=>registry[item.name] && !excluded.has(item.name) &&
    (!name || item.name===name)).sort((a,b)=>registry[b.name].foodPoints-registry[a.name].foodPoints)[0];
}

function allowedFood(client,name) {
  return !!client.registry?.foodsByName?.[name] && !excluded.has(name);
}

async function eat(client,food,signal,eligible) {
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
    if (client.heldItem?.name!==food.name) await client.equip(food,'hand');
    signal.throwIfAborted();
    if (!eligible() || client.heldItem?.name!==food.name) return;
    using=true;
    await client.consume();
  } finally {
    if (client.usingHeldItem) release();
    signal.removeEventListener('abort',release);
  }
}

module.exports = {eatActions,validateEat,selectFood,allowedFood,eat};
