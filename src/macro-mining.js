'use strict';

const { setTimeout: sleep } = require('node:timers/promises');
const { Vec3 } = require('vec3');
const {matchesItem} = require('./macro-items');

const handNames = new Map([['Main hand','hand'],['Off hand','off-hand']]);
const coordinates = /^(-?\d+)\s+(-?\d+)\s+(-?\d+)$/;

function validateMining(type, config, templates = true) {
  if (type === 'Left click once') {
    if (!Number.isFinite(config.reach) || config.reach<1 || config.reach>5) {
      throw Error('Left click once · jangkauan 1–5 blok.');
    }
    if (typeof (config.target ?? '') !== 'string') throw Error('Left click once · isi koordinat X Y Z.');
    if (config.target?.trim()) validateMining('Hold left click',{target:config.target,maxHold:30},templates);
    return;
  }
  if (type === 'Hold item' || type === 'Tool durability') {
    if (!handNames.has(config.hand)) throw Error(type+' · pilih tangan.');
    if (!(type === 'Tool durability' && (config.item==null || config.item==='')) &&
        (typeof config.item !== 'string' || (!/^(?:[\w.-]+:)?[a-z_0-9]+$/.test(config.item.trim()) && !(templates && type === 'Hold item' && /\{\{/.test(config.item))))) {
      throw Error(type+' · Item ID tidak valid.');
    }
  }
  if (type === 'Tool durability' &&
      (!Number.isSafeInteger(config.remaining) || config.remaining < 0 || config.remaining > 100000)) {
    throw Error('Tool durability · ambang durability tidak valid.');
  }
  if (type === 'Hold left click') {
    if (!Number.isFinite(config.maxHold) || config.maxHold < 1 || config.maxHold > 900) {
      throw Error('Hold left click · durasi harus antara 1 dan 900 detik.');
    }
    const target = config.target ?? '';
    if (templates && typeof target === 'string' && /\{\{/.test(target)) return;
    if (typeof target !== 'string' || (target.trim() && !coordinates.test(target.trim()))) {
      throw Error('Hold left click · kosongkan untuk arah pandang atau isi koordinat X Y Z.');
    }
    if (target.trim()) {
      const parts = target.trim().split(/\s+/).map(Number);
      if (parts.some(value => !Number.isSafeInteger(value) || Math.abs(value) > 30_000_000)) {
        throw Error('Koordinat blok di luar batas.');
      }
    }
  }
}

function heldItem(client, hand) {
  if (hand === 'Main hand') return client.heldItem;
  return client.getEquipmentDestSlot && !client.supportFeature('doesntHaveOffHandSlot')
    ? client.inventory.slots[client.getEquipmentDestSlot('off-hand')] : null;
}

function remainingDurability(client, item, expected) {
  if (!matchesItem(item,expected)) return null;
  const customMax = item.components?.find(c=>['max_damage','minecraft:max_damage'].includes(c.type))?.data;
  const max = customMax ?? (item.maxDurability || client.registry?.items?.[item.type]?.maxDurability);
  return Number.isFinite(max) && max > 0 ? Math.max(0,max-(item.durabilityUsed ?? 0)) : null;
}

function createMiningRun(client, controller, check, log, stops) {
  const { signal } = controller;
  const durability = stops.filter(stop => stop.type === 'Tool durability');
  const lastTool = new Map();
  let hold;

  const held = hand => heldItem(client,hand);

  function checkDurability() {
    if (signal.aborted) return;
    for (const stop of durability) {
      const config = stop.config;
      const item = held(config.hand);
      if (!item) {
        if (lastTool.has(stop.id)) controller.abort('Tool durability · '+lastTool.get(stop.id)+' lepas atau hancur.');
      } else {
        const remaining = remainingDurability(client,item,config);
        if (remaining === null) {
          if (hold && lastTool.has(stop.id)) {
            controller.abort('Tool durability · '+lastTool.get(stop.id)+' diganti saat menambang.');
            return;
          }
          lastTool.delete(stop.id);
          continue;
        }
        lastTool.set(stop.id,item.name);
        if (remaining <= config.remaining) {
          controller.abort('Tool durability · '+item.name+' tersisa '+remaining+' (batas '+config.remaining+').');
        }
      }
      if (signal.aborted) return;
    }
  }

  async function equip(config) {
    validateMining('Hold item',config,false);
    if (hold) throw Error('Lepaskan klik kiri sebelum mengganti item.');
    if (client.currentWindow) throw Error('Tutup menu sebelum memakai Hold item.');
    if (config.hand === 'Off hand' && client.supportFeature('doesntHaveOffHandSlot')) {
      throw Error('Off hand tidak tersedia pada versi Minecraft ini.');
    }
    if (client.inventory.selectedItem) throw Error('Hold item · kursor inventory masih memegang item.');
    if (!matchesItem(held(config.hand),config,true)) {
      const candidates = client.inventory.items().filter(entry => matchesItem(entry,config,true));
      const item = candidates.find(entry=>entry.slot>=client.QUICK_BAR_START) ?? candidates[0];
      if (!item) throw Error('Item tidak ditemukan · '+config.item);
      await client.equip(item,handNames.get(config.hand));
    }
    const inHand = held(config.hand);
    if (!matchesItem(inHand,config,true)) throw Error('Gagal memegang item · '+config.item);
    checkDurability();
    check();
    log('Item dipegang · '+inHand.name+' · '+config.hand);
  }

  function cancel(session) {
    session.controller.abort();
    if (session.block && client.targetDigBlock === session.block) client.stopDigging();
  }

  async function release(report = true) {
    const session = hold;
    if (!session) return;
    hold = undefined;
    if (session.awaitingServer && !signal.aborted) session.releasing=true;
    else cancel(session);
    await session.task;
    if (report) log('Klik kiri dilepas.');
  }

  function onAbort() { if (hold) cancel(hold); }
  function onWindowOpen() { if (hold) cancel(hold); }
  function onInventoryChange() { checkDurability(); }
  signal.addEventListener('abort',onAbort);
  client.on('windowOpen',onWindowOpen);
  if (durability.length) {
    client.on('heldItemChanged',onInventoryChange);
    client.inventory.on('updateSlot',onInventoryChange);
  }

  function targetBlock(position) {
    return position ? client.blockAt(position) : client.blockAtCursor(5);
  }

  async function prepare(block, position, limit,type='Hold left click') {
    if (position) {
      const eye = client.entity.position.offset(0,client.entity.eyeHeight ?? 1.62,0);
      const center = block.position.offset(.5,.5,.5);
      const direction = center.minus(eye);
      const hit = client.world.raycast(eye,direction.unit(),direction.norm()+.1);
      if (!hit?.position.equals(position)) throw Error(type+' · blok terhalang atau tidak terlihat.');
      await client.lookAt(hit.intersect,true);
      limit.throwIfAborted();
    }
    checkDurability();
    check();
    limit.throwIfAborted();
    if (client.currentWindow) throw Error(type+' · tutup menu sebelum menambang.');
    const current = client.blockAt(block.position);
    if (!current || current.stateId !== block.stateId) return null;
    if (client.targetDigBlock) throw Error(type+' · bot sedang menambang dengan kontrol lain.');
    return current;
  }

  async function digConfirmed(session,limit) {
    const block=session.block;
    let confirmed = false;
    function update(position,name) {
      if (position.equals(block.position)) confirmed = ['air','cave_air','void_air'].includes(name);
    }
    client.on('macroServerBlock',update);
    try {
      await client.dig(block,'ignore');
      // Mineflayer resolves dig() immediately after predicting air locally.
      session.awaitingServer=true;
      const deadline = performance.now()+2500;
      while (!confirmed) {
        limit.throwIfAborted();
        check();
        if (performance.now()>=deadline) throw Error('Blok pecah belum dikonfirmasi server.');
        await sleep(25,null,{signal:limit});
      }
      client.emit('macroMined',block.name);
    } finally {
      if (session.awaitingServer && !confirmed && limit.aborted && !signal.aborted) {
        controller.abort('Konfirmasi blok pecah terputus.');
      }
      session.awaitingServer=false;
      client.removeListener('macroServerBlock',update);
    }
  }

  function start(config) {
    validateMining('Hold left click',config,false);
    if (hold) throw Error('Klik kiri masih ditahan.');
    if (client.currentWindow) throw Error('Hold left click · tutup menu sebelum menambang.');
    checkDurability();
    check();
    const target = config.target?.trim();
    const position = target ? new Vec3(...target.split(/\s+/).map(Number)) : null;
    const first = targetBlock(position);
    if (!client.canDigBlock(first)) throw Error('Hold left click · blok target tidak dapat dijangkau.');
    const session = {controller:new AbortController(),block:null};
    hold = session;
    const timeout = AbortSignal.timeout(Math.ceil(config.maxHold*1000));
    const limit = AbortSignal.any([signal,session.controller.signal,timeout]);
    const stopDigging = () => {
      if (session.block && client.targetDigBlock === session.block) client.stopDigging();
    };
    limit.addEventListener('abort',stopDigging,{once:true});
    log('Klik kiri ditahan · '+first.name+' · '+first.position);
    session.task = (async () => {
      try {
        while (!limit.aborted) {
          checkDurability();
          check();
          const block = targetBlock(position);
          if (client.canDigBlock(block)) {
            session.block = await prepare(block,position,limit);
            if (session.block) {
              limit.throwIfAborted();
              check();
              await digConfirmed(session,limit);
              limit.throwIfAborted();
              session.block = null;
              log('Blok ditambang · '+block.name);
              if (session.releasing) break;
            }
          }
          await sleep(120,null,{signal:limit});
        }
      } catch (error) {
        if (!limit.aborted && !signal.aborted) {
          const message = String(error?.message ?? error);
          controller.abort(message.startsWith('Hold left click') ? message : 'Hold left click · '+message);
        }
      } finally {
        limit.removeEventListener('abort',stopDigging);
        if (timeout.aborted && !signal.aborted && hold === session) {
          hold = undefined;
          log('Klik kiri dilepas setelah batas waktu.');
        } else if (session.controller.signal.aborted && !signal.aborted && hold === session) {
          hold = undefined;
          log('Klik kiri dilepas saat menu terbuka.');
        }
      }
    })();
  }

  async function clickOnce(config,beforeAction) {
    validateMining('Left click once',config,false);
    if (hold || client.targetDigBlock || client.currentWindow) throw Error('Left click once · kontrol klik kiri sedang digunakan.');
    const text=config.target?.trim();
    const position=text ? new Vec3(...text.split(/\s+/).map(Number)) : null;
    const block=position ? client.blockAt(position) : client.blockAtCursor(config.reach);
    if (!position && !block) {
      beforeAction();
      client.swingArm();
      return;
    }
    const eye=client.entity.position.offset(0,client.entity.eyeHeight ?? 1.62,0);
    if (!client.canDigBlock(block) || eye.distanceTo(block.position.offset(.5,.5,.5))>config.reach) {
      throw Error('Left click once · blok tidak dapat dijangkau.');
    }
    const session={controller:new AbortController(),block:null};
    hold=session;
    const timeout=AbortSignal.timeout(30000);
    const limit=AbortSignal.any([signal,session.controller.signal,timeout]);
    const stopDigging=()=>{if (session.block && client.targetDigBlock===session.block) client.stopDigging();};
    limit.addEventListener('abort',stopDigging,{once:true});
    try {
      beforeAction(false);
      session.block=await prepare(block,position,limit,'Left click once');
      if (!session.block) throw Error('Left click once · blok target berubah.');
      limit.throwIfAborted();
      beforeAction();
      await digConfirmed(session,limit);
      limit.throwIfAborted();
    } catch (error) {
      if (timeout.aborted && !signal.aborted) throw Error('Left click once · waktu menambang habis.');
      throw error;
    } finally {
      limit.removeEventListener('abort',stopDigging);
      if (hold===session) hold=undefined;
    }
  }

  return { equip, start, clickOnce, release, checkDurability, isHeld: () => !!hold, async dispose() {
    signal.removeEventListener('abort',onAbort);
    client.removeListener('windowOpen',onWindowOpen);
    if (durability.length) {
      client.removeListener('heldItemChanged',onInventoryChange);
      client.inventory.removeListener('updateSlot',onInventoryChange);
    }
    await release(false);
  }};
}

module.exports = {createMiningRun,validateMining,heldItem,remainingDurability};
