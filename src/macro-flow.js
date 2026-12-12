'use strict';

const { setImmediate: nextTurn } = require('node:timers/promises');
const { matchesWindow,validateWindowFilters } = require('./macro-gui');
const { heldItem,remainingDurability,validateMining } = require('./macro-mining');

const collections = ['Input lines','Inventory items','Nearby players','Nearby entities','Blocks in range'];
const operators = ['=','!=','≠','>','>=','≥','<','<=','≤'];
const variablePath = /^[a-zA-Z_]\w{0,63}(?:\.[a-zA-Z_]\w{0,63})?$/;
const int = (value,min,max) => Number.isInteger(value) && value >= min && value <= max;
const nameFilter = value => String(value ?? '').trim().toLowerCase().replace(/^minecraft:/,'');
const itemId = /^(?:minecraft:)?[a-z0-9_]+$/i;
const windowChecks = new Set(['Window is open','Window slot holds item','Window slot is empty']);
const slotChecks = new Set(['Slot holds item','Slot is empty','Window slot holds item','Window slot is empty']);
const itemChecks = new Set(['Has an item','Item is gone','Slot holds item','Window slot holds item']);

function validateInventoryFull(config) {
  const {capacity = 'No empty slot', item} = config;
  if (!['No empty slot','No room for item'].includes(capacity)) throw Error('Mode kapasitas inventory tidak valid.');
  if (capacity === 'No room for item' && (typeof item !== 'string' || !itemId.test(item.trim()))) {
    throw Error('Isi Item ID untuk memeriksa kapasitas inventory.');
  }
}

function inventoryFull(client, config) {
  const inventory = client.inventory;
  if (!inventory) return false;
  const slots = inventory.slots.slice(inventory.inventoryStart,inventory.inventoryEnd);
  const itemName = nameFilter(config.item);
  return slots.length > 0 && slots.every(item => item && (config.capacity !== 'No room for item' ||
    item.name !== itemName || item.count >= item.stackSize));
}

function validateCheck(config) {
  const {check,hp,variable,operator,item,slot} = config;
  if (check === 'Inventory full') return validateInventoryFull(config);
  if (check === 'Tool is worn') return validateMining('Tool durability',config);
  if (windowChecks.has(check)) validateWindowFilters(config);
  if (slotChecks.has(check) && !int(slot,0,127)) throw Error(check+' · indeks slot harus antara 0 dan 127.');
  if (itemChecks.has(check)) {
    if (typeof item !== 'string' || !itemId.test(item.trim())) throw Error(check+' · Item ID tidak valid.');
    const amount = check === 'Has an item' ? config.minimum : config.amount ?? 1;
    if (check !== 'Item is gone' && !int(amount,1,4096)) throw Error(check+' · jumlah harus antara 1 dan 4096.');
  }
  if (windowChecks.has(check) || slotChecks.has(check) || itemChecks.has(check)) return;
  if (!(check === 'Health is low' && Number.isFinite(hp) && hp >= 0 && hp <= 2048) &&
      !(check === 'A variable' && typeof variable === 'string' && variablePath.test(variable) && operators.includes(operator))) {
    throw Error(check+' · kondisi belum didukung atau konfigurasi tidak valid.');
  }
}

function validateLoop(type, config) {
  if (type === 'Repeat') {
    if (!int(config.limit,1,1000) || !['Fixed count','While','Until'].includes(config.repeatMode)) throw Error('Mode atau batas Repeat tidak valid.');
    if (config.repeatMode === 'Fixed count') {
      if (!int(config.count,1,config.limit)) throw Error('Jumlah Repeat harus antara 1 dan batas iterasi.');
    } else validateCheck(config);
  } else if (type === 'For each') {
    if (!collections.includes(config.collection) || typeof config.binding !== 'string' ||
        !/^[a-zA-Z_]\w{0,63}$/.test(config.binding) || !int(config.limit,1,100)) {
      throw Error('Sumber, nama variabel, atau batas For each tidak valid.');
    }
    if (config.collection === 'Input lines' && (typeof config.lines !== 'string' || config.lines.length > 12000)) {
      throw Error('For each · isi daftar baris, maksimum 12000 karakter.');
    }
    if (config.collection !== 'Input lines' && config.collection !== 'Inventory items' && !int(config.radius,1,32)) {
      throw Error('Radius For each harus antara 1 dan 32 blok.');
    }
    if (config.filter != null && (typeof config.filter !== 'string' || config.filter.length > 120)) throw Error('Filter For each tidak valid.');
  } else if (typeof config.task !== 'string' || !config.task.trim() || config.task.length > 80 ||
      !Number.isFinite(config.timeout) || config.timeout < 1 || config.timeout > 300) {
    throw Error('One at a time · isi kunci tugas dan timeout 1–300 detik.');
  }
}

function lookup(variables, reference) {
  const [name, field] = reference.split('.');
  if (!variables.has(name)) throw Error('Variabel belum diisi · '+name);
  const value = variables.get(name);
  if (!field) return value?.value ?? value;
  if (!value || typeof value !== 'object' || !Object.hasOwn(value,field)) throw Error('Field variabel tidak tersedia · '+reference);
  return value[field];
}

function interpolate(value, variables) {
  return String(value ?? '').replace(/\{\{\s*([a-zA-Z_]\w*(?:\.[a-zA-Z_]\w*)?)\s*\}\}/g,
    (_,reference) => String(lookup(variables,reference)));
}

function evaluate(config, client, variables) {
  const {check,slot} = config;
  if (check === 'Health is low') return client.health <= config.hp;
  if (check === 'Inventory full') return inventoryFull(client,config);
  if (check === 'Tool is worn') {
    const remaining = remainingDurability(client,heldItem(client,config.hand),config.item);
    return remaining !== null && remaining <= config.remaining;
  }
  if (check === 'Has an item' || check === 'Item is gone') {
    if (!client.inventory) return false;
    const name = nameFilter(config.item);
    const count = client.inventory.items().reduce((total,item) => total + (item.name === name ? item.count : 0),0);
    return check === 'Has an item' ? count >= config.minimum : count === 0;
  }
  if (windowChecks.has(check) && !matchesWindow(client.currentWindow,config)) return false;
  if (check === 'Window is open') return true;
  if (slotChecks.has(check)) {
    const window = windowChecks.has(check) ? client.currentWindow : client.inventory;
    const size = windowChecks.has(check) ? window.inventoryStart : window?.slots.length;
    if (!(slot >= 0 && slot < size)) return false;
    const item = window.slots[slot];
    if (check.endsWith('is empty')) return !item;
    return !!item && item.name === nameFilter(config.item) && item.count >= (config.amount ?? 1);
  }
  const a = lookup(variables,config.variable);
  const b = interpolate(config.operand,variables);
  const equal = String(a) === b;
  const left = Number(a);
  const right = Number(b);
  return ({'=':equal,'!=':!equal,'≠':!equal,'>':left>right,'>=':left>=right,'≥':left>=right,
    '<':left<right,'<=':left<=right,'≤':left<=right})[config.operator];
}

function collect(client, config) {
  const {collection,limit,radius} = config;
  if (collection === 'Input lines') return config.lines.split(/\r?\n/).map(line=>line.trim()).filter(Boolean).slice(0,limit);
  const filter = nameFilter(config.filter);
  const matches = value => !filter || nameFilter(value).includes(filter);
  if (collection === 'Inventory items') {
    return client.inventory.items().filter(item=>matches(item.name)).slice(0,limit)
      .map(item=>({value:item.name,name:item.name,count:item.count,slot:item.slot}));
  }
  if (collection === 'Blocks in range') {
    return client.findBlocks({matching:block=>block && block.type !== 0 && matches(block.name),maxDistance:radius,count:limit})
      .map(pos=>({value:[pos.x,pos.y,pos.z].join(' '),
        name:client.blockAt(pos)?.name,x:pos.x,y:pos.y,z:pos.z}));
  }
  const origin = client.entity.position;
  return Object.values(client.entities).filter(entity=> entity !== client.entity &&
    (collection !== 'Nearby players' || entity.type === 'player') &&
    entity.position?.distanceTo(origin) <= radius && matches(entity.username ?? entity.name))
    .sort((a,b)=>a.position.distanceTo(origin)-b.position.distanceTo(origin) || a.id-b.id)
    .slice(0,limit).map(entity=>({value:entity.username ?? entity.name,name:entity.username ?? entity.name,
      id:entity.id,x:entity.position.x,y:entity.position.y,z:entity.position.z}));
}

async function repeat(config, execute, condition, checkpoint, log) {
  const fixed = config.repeatMode === 'Fixed count';
  const cap = fixed ? config.count : config.limit;
  for (let index=0;index<cap;index++) {
    checkpoint();
    if (config.repeatMode === 'While' && !condition(config)) return true;
    log('Repeat · '+(index+1)+' / '+cap);
    if (!await execute()) return false;
    if (config.repeatMode === 'Until' && condition(config)) return true;
    await nextTurn();
  }
  if (!fixed && (config.repeatMode !== 'While' || condition(config))) throw Error('Batas iterasi Repeat tercapai.');
  return true;
}

// One exclusive lease per member, Minecraft server and task key.
function createTaskLocks() {
  const tasks = new Map();
  function grant(key, task, waiter) {
    task.held = true;
    let released = false;
    waiter.finish(() => {
      if (released) return;
      released = true;
      task.held = false;
      const next = task.waiters.shift();
      if (next) grant(key,task,next);
      else tasks.delete(key);
    });
  }
  return function acquire(key, seconds, signal) {
    signal.throwIfAborted();
    const task = tasks.get(key) ?? {held:false,waiters:[]};
    tasks.set(key,task);
    return new Promise((resolve,reject) => {
      const deadline = AbortSignal.any([signal,AbortSignal.timeout(Math.ceil(seconds*1000))]);
      const waiter = {finish(release) {
        deadline.removeEventListener('abort',abort);
        resolve(release);
      }};
      function abort() {
        const index = task.waiters.indexOf(waiter);
        if (index >= 0) task.waiters.splice(index,1);
        deadline.removeEventListener('abort',abort);
        reject(Error(signal.aborted ? 'Giliran dibatalkan.' : 'Timeout menunggu giliran.'));
      }
      if (task.held) {
        task.waiters.push(waiter);
        deadline.addEventListener('abort',abort,{once:true});
      } else grant(key,task,waiter);
    });
  };
}

module.exports = {validateCheck,validateInventoryFull,inventoryFull,validateLoop,interpolate,evaluate,collect,repeat,createTaskLocks};
