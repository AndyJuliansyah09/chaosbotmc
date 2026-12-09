'use strict';

const { itemInfo } = require('./items');
const { slots } = require('./resource-models');

function attachAppearance(session, socket) {
  const bot = session.bot;
  const Item = require('prismarine-item')(bot.registry);
  const identifiers = new WeakMap();
  const signatures = new Map();
  const visibleEntities = new Set();
  let count = 0;

  function variant(item, slot) {
    // Explicit item models can replace a base item without CustomModelData.
    const info = itemInfo(item);
    const model = info && session.customModel?.(info);
    if (!model) return null;
    if (!identifiers.has(model)) {
      if (count >= 256) return null;
      identifiers.set(model, ++count);
      socket.emit('viewer:model', { id: count, ...model });
    }
    return { id: identifiers.get(model), slot };
  }

  function update(entity) {
    if (!entity || entity === bot.entity || !socket.connected || !entity.name || !entity.position || !visibleEntities.has(entity.id)) return;
    const keys = bot.registry.entitiesByName[entity.name]?.metadataKeys || [];
    const metadata = key => {
      const index = keys.indexOf(key);
      return index === -1 ? undefined : entity.metadata?.[index];
    };
    const isDisplay = entity.name === 'item_display';
    const isStand = entity.name === 'armor_stand';
    const worn = isStand || entity.type === 'player' || entity.username;
    if (!isDisplay && !worn) return;
    const models = [];
    if (isDisplay) {
      try {
        const stack = metadata('item_stack');
        const slot = slots[metadata('item_display')] || 'none';
        const model = stack && variant(Item.fromNotch(stack), slot);
        if (model) models.push(model);
      } catch { /* An incomplete item metadata packet has no visible model yet. */ }
    } else {
      const left = Boolean(metadata('player_main_hand') === 0);
      const equipment = entity.equipment || [];
      for (const [index, slot] of [[5, 'head'], [0, left ? 'thirdperson_lefthand' : 'thirdperson_righthand'],
        [1, left ? 'thirdperson_righthand' : 'thirdperson_lefthand']]) {
        const model = variant(equipment[index], slot);
        if (model) models.push(model);
      }
    }
    const appearance = {
      id: entity.id, models,
      hideBody: isDisplay || (isStand && Boolean(metadata('shared_flags') & 0x20)),
      display: isDisplay ? {
        translation: metadata('translation'), scale: metadata('scale'),
        left: metadata('left_rotation'), right: metadata('right_rotation'),
      } : null,
      head: isStand ? metadata('head_pose') : null,
      leftArm: isStand ? metadata('left_arm_pose') : null,
      rightArm: isStand ? metadata('right_arm_pose') : null,
      size: isStand && (metadata('client_flags') & 1) ? .5 : 1,
    };
    if (!appearance.hideBody && !models.length && !signatures.has(entity.id)) return;
    const signature = JSON.stringify(appearance);
    if (signatures.get(entity.id) === signature) return;
    signatures.set(entity.id, signature);
    socket.emit('viewer:appearance', appearance);
  }

  bot.on('entityUpdate', update);
  bot.on('entityEquip', update);
  const refresh = () => { for (const entity of Object.values(bot.entities)) update(entity); };
  bot.on('viewerResourcePack', refresh);
  socket.once('disconnect', () => {
    bot.off('entityUpdate', update);
    bot.off('entityEquip', update);
    bot.off('viewerResourcePack', refresh);
  });

  return {
    show(entity) {
      if (!entity) return;
      visibleEntities.add(entity.id);
      update(entity);
    },
    forget(id) {
      visibleEntities.delete(id);
      signatures.delete(id);
    },
  };
}

module.exports = { attachAppearance };
