'use strict';

const {itemName} = require('./macro-items');
const {itemInfo} = require('./items');

function validateInventoryEvent({item,amount = 1}) {
  if (typeof item !== 'string' || !/^(?:minecraft:)?[a-z0-9_]+$/i.test(item.trim()) ||
      !Number.isInteger(amount) || amount < 1 || amount > 4096) {
    throw Error('Event inventory · isi Item ID dan jumlah antara 1 dan 4096.');
  }
}

function inventoryKey({item,customName,modelData}) {
  const model = modelData==null || modelData==='' ? null : Number(modelData);
  return JSON.stringify([itemName(item),customName?.trim() || '',model]);
}

function observeInventory(inventory, onChange) {
  function totals() {
    const result = new Map();
    for (const entry of inventory.items()) {
      function add(customName,modelData) {
        const key=inventoryKey({item:entry.name,customName,modelData});
        result.set(key,(result.get(key) || 0)+entry.count);
      }
      add();
      const info=itemInfo(entry);
      if (info?.title) add(info.title);
      if (info?.cmd!=null) {
        add('',info.cmd);
        if (info.title) add(info.title,info.cmd);
      }
    }
    return result;
  }

  let previous = totals();
  let pending;
  function flush() {
    pending = undefined;
    const before = previous;
    const after = previous = totals();
    const added=new Map(), removed=new Map();
    for (const key of new Set([...before.keys(),...after.keys()])) {
      const delta = (after.get(key) || 0)-(before.get(key) || 0);
      if (delta) (delta>0 ? added : removed).set(key,Math.abs(delta));
    }
    if (added.size) onChange('Item appears',{changes:added});
    if (removed.size) onChange('Item disappears',{changes:removed});
  }
  function schedule() {
    // One inventory packet can update many slots, including both ends of a move.
    pending ??= setImmediate(flush);
  }
  inventory.on('updateSlot',schedule);
  return {
    reset() {
      clearImmediate(pending);
      pending = undefined;
      previous = totals();
    },
    close() {
      clearImmediate(pending);
      inventory.removeListener('updateSlot',schedule);
    },
  };
}

module.exports = {inventoryKey,validateInventoryEvent,observeInventory};
