'use strict';

const itemName = value => String(value ?? '').trim().toLowerCase().replace(/^minecraft:/,'');

function validateInventoryEvent({item,amount = 1}) {
  if (typeof item !== 'string' || !/^(?:minecraft:)?[a-z0-9_]+$/i.test(item.trim()) ||
      !Number.isInteger(amount) || amount < 1 || amount > 4096) {
    throw Error('Event inventory · isi Item ID dan jumlah antara 1 dan 4096.');
  }
}

function observeInventory(inventory, onChange) {
  function totals() {
    const result = new Map();
    for (const item of inventory.items()) result.set(item.name,(result.get(item.name) || 0)+item.count);
    return result;
  }

  let previous = totals();
  let pending;
  function flush() {
    pending = undefined;
    const before = previous;
    const after = previous = totals();
    for (const name of new Set([...before.keys(),...after.keys()])) {
      const delta = (after.get(name) || 0)-(before.get(name) || 0);
      if (delta) onChange(delta > 0 ? 'Item appears' : 'Item disappears',{item:name,amount:Math.abs(delta)});
    }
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

module.exports = {itemName,validateInventoryEvent,observeInventory};
