'use strict';

const {itemInfo} = require('./items');

const itemName = value => String(value ?? '').trim().toLowerCase().replace(/^minecraft:/,'');

// Unknown plugin data is significant too. Anvil names, enchantments and
// data that has no visible lore must not disappear in a bulk operation.
function protectedItem(item) {
  if (!item) return false;
  const tags = item.nbt?.value ?? item.nbt;
  if (tags && Object.keys(tags).some(key=>key!=='Damage')) return true;
  if (item.removedComponents?.length) return true;
  return item.components?.some(component=>itemName(component.type)!=='damage') ?? false;
}

function validateItemFilter(config) {
  const {customName,modelData} = config;
  if (customName != null && (typeof customName!=='string' || customName.length>80 || /[\r\n]/.test(customName))) {
    throw Error('Nama custom harus berupa teks maksimal 80 karakter.');
  }
  if (modelData != null && modelData!=='' &&
      (!['number','string'].includes(typeof modelData) || !/^-?\d+$/.test(String(modelData)) ||
        Number(modelData)<-2147483648 || Number(modelData)>2147483647)) {
    throw Error('CustomModelData harus berupa bilangan bulat 32-bit.');
  }
}

function matchesItem(item,config,plainByDefault=false) {
  if (!item || (config.item?.trim() && item.name!==itemName(config.item))) return false;
  const title = config.customName?.trim();
  const model = config.modelData;
  const byModel = model != null && model!=='';
  if (!title && !byModel) return !plainByDefault || !protectedItem(item);
  const info = itemInfo(item);
  return !!info && (!title || info.title===title) && (!byModel || info.cmd===Number(model));
}

// Send only fields that the member editor can match, never raw item NBT.
function itemChoices(client,menu) {
  const window=menu ? client.currentWindow : client.inventory;
  if (!window) throw Error(menu ? 'Buka menu di bot terlebih dahulu.' : 'Inventory belum siap.');
  const choices=[];
  const end=menu ? window.inventoryStart : window.slots.length;
  for (let slot=menu ? 0 : 5; slot<end; slot++) {
    const item=window.slots[slot];
    const info=itemInfo(item);
    if (!info) continue;
    choices.push({slot,item:info.name,customName:info.title,modelData:info.cmd,protected:protectedItem(item)});
  }
  return choices;
}

module.exports = {itemName,protectedItem,validateItemFilter,matchesItem,itemChoices};
