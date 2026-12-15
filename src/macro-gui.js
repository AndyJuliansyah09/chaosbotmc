'use strict';

const { setTimeout: sleep } = require('node:timers/promises');
const { performance } = require('node:perf_hooks');
const {matchesItem} = require('./macro-items');
const { formatMinecraftChat } = require('./minecraft-chat');

const identifier = value => String(value ?? '').trim().toLowerCase().replace(/^minecraft:/,'');
const normalize = value => String(value ?? '').trim().toLowerCase();
const clicks = new Map([['Left click',[0,0]],['Right click',[1,0]],['Shift click',[0,1]]]);

function titleOf(window) {
  let value = window.title;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch {}
  }
  // Version-specific chat components can arrive as NBT instead of JSON.
  try {
    if (value?.type && 'value' in value) value = require('prismarine-nbt').simplify(value);
    return formatMinecraftChat(value).text.slice(0,4096);
  } catch {
    // Ignore malformed server components instead of throwing from windowOpen.
    return '';
  }
}

function matchesWindow(window, config) {
  return !!window && (!config.title?.trim() || normalize(titleOf(window)) === normalize(config.title)) &&
    (!config.windowType?.trim() || identifier(window.type) === identifier(config.windowType));
}

// Mineflayer 4.39 records lastDigTime with performance.now(). Also accept older
// clients that used an epoch timestamp.
function sinceDig(client) {
  const stamp = client.lastDigTime;
  if (stamp == null) return Infinity;
  return (stamp >= performance.timeOrigin ? Date.now() : performance.now()) - stamp;
}

function validateWindowFilters(config) {
  for (const key of ['title','windowType']) {
    if (config[key] != null && (typeof config[key] !== 'string' || config[key].length > 160)) throw Error('Filter GUI tidak valid.');
  }
}

function validateGui(type, config) {
  validateWindowFilters(config);
  if (config.result != null && (typeof config.result !== 'string' || config.result.length > 160)) throw Error('Konfirmasi GUI tidak valid.');
  if ((type !== 'Close GUI' || config.timeout != null) &&
      (!Number.isFinite(config.timeout) || config.timeout < 1 || config.timeout > 120)) {
    throw Error('Timeout GUI harus antara 1 dan 120 detik.');
  }
  if (type === 'Wait for' && (!['Window opens','Window is open'].includes(config.check) ||
      !['Fail','Continue'].includes(config.onTimeout))) throw Error('Wait for Fase 2 mendukung Window opens.');
  if (type === 'Use GUI' && (!config.title?.trim() && !config.windowType?.trim())) throw Error('Use GUI perlu judul atau jenis window.');
  if (type === 'Use GUI' && (!Number.isInteger(config.slot) || config.slot < 0 || config.slot > 127 ||
      typeof config.item !== 'string' || !/^(?:[\w.-]+:)?[a-z_0-9]+$/.test(config.item.trim()) || !clicks.has(config.click))) {
    throw Error('Periksa slot, Item ID dan jenis klik Use GUI.');
  }
}

// A run tracks object identity so a replacement menu cannot receive a pending click.
function createGuiRun(client, signal, check, log, triggerWindow) {
  let opened = triggerWindow;
  let owned = triggerWindow;
  let listener;
  function onOpen(window) { opened = window; listener?.(); }
  function onClose(window) { if (opened === window) opened = undefined; listener?.(); }
  client.on('windowOpen',onOpen);
  client.on('windowClose',onClose);

  function until(predicate, limit, events = [], start = null) {
    const deadline = AbortSignal.any([signal,AbortSignal.timeout(Math.ceil(limit * 1000))]);
    return new Promise((resolve,reject) => {
      let settled = false;
      function finish(value,error) {
        if (settled) return;
        settled = true;
        listener = undefined;
        for (const [event, handler] of events) client.removeListener(event,handler);
        deadline.removeEventListener('abort',abort);
        if (error) reject(error); else resolve(value);
      }
      function abort() {
        if (signal.aborted) finish(undefined,Error('Run dihentikan.'));
        else finish(false);
      }
      function update() {
        try { const value = predicate(); if (value) finish(value); }
        catch (error) { finish(undefined,error); }
      }
      listener = update;
      for (const [event, handler] of events) client.on(event,handler);
      deadline.addEventListener('abort',abort,{once:true});
      if (deadline.aborted) return abort();
      // Attach evidence listeners before the click. Track the Mineflayer promise separately
      // so a late failure cannot turn into an unhandled rejection after cancellation.
      if (start) {
        try { Promise.resolve(start(update)).catch(error=>finish(undefined,error)); }
        catch (error) { finish(undefined,error); }
      }
      update();
    });
  }

  async function waitFor(config) {
    const window = await until(() => {
      const candidate = config.check === 'Window is open' ? client.currentWindow : opened;
      return candidate === client.currentWindow && matchesWindow(candidate,config) && candidate;
    },config.timeout);
    if (!window) {
      if (config.onTimeout === 'Continue') { log('Window opens · timeout, lanjut'); return; }
      throw Error('Timeout menunggu window' + (config.title ? ' · '+config.title : '.'));
    }
    owned = window;
    log('Window siap · '+titleOf(window));
  }

  async function use(config) {
    const window = owned || opened;
    if (window !== client.currentWindow || !matchesWindow(window,config)) throw Error('Use GUI · window hilang atau tidak cocok.');
    if (!Number.isInteger(window.inventoryStart) || config.slot >= window.inventoryStart) throw Error('Use GUI · slot berada di luar menu.');
    // Mineflayer can otherwise wait internally when a high slot follows a dig.
    const delay = config.slot >= client.QUICK_BAR_START ? 550 - sinceDig(client) : 0;
    if (delay > 0) await sleep(delay,null,{signal});
    check();
    if (delay > 0 && sinceDig(client) < 500) throw Error('Use GUI · bot masih menggali.');
    if (client.currentWindow !== window || !matchesWindow(window,config)) throw Error('Use GUI · window berganti sebelum klik.');
    if (!matchesItem(window.slots[config.slot],config)) throw Error('Use GUI · item pada slot '+config.slot+' tidak cocok.');
    if (window.selectedItem) throw Error('Use GUI · kursor inventory masih berisi item.');
    owned = window;
    let ack = false;
    let evidence = false;
    const expected = normalize(config.result);
    const confirm = () => { evidence = true; listener?.(); };
    let dispatched = false;
    let observed;
    try {
      observed = await until(() => ack && evidence, config.timeout, [
        ['messagestr',(message,position,json,sender) => {
          if (expected && !sender && position === 'system' && normalize(message).includes(expected)) confirm();
        }],
        ['windowClose',closed => { if (!expected && closed === window) confirm(); }],
      ], async update => {
        dispatched = true;
        await client.clickWindow(config.slot,...clicks.get(config.click));
        ack = true;
        update();
      });
    } catch (error) {
      if (dispatched && !evidence) log('Hasil klik belum diketahui, klik tidak diulang.');
      throw error;
    }
    if (!observed) throw Error('Use GUI · hasil klik belum diketahui, klik tidak diulang.');
    log('Klik slot '+config.slot+' dikonfirmasi'+(expected ? ' · '+config.result : ' · window ditutup server'));
  }

  async function close(config) {
    if (!owned) throw Error('Close GUI · tidak ada window yang dibuka macro.');
    if (!client.currentWindow) { log('Window sudah ditutup server'); return; }
    if (client.currentWindow !== owned || !matchesWindow(owned,config)) throw Error('Close GUI · window berganti atau tidak cocok.');
    check();
    let ack = false;
    const closed = await until(() => ack && client.currentWindow !== owned,config.timeout ?? 5,[],async update => {
      await client.closeWindow(owned);
      ack = true;
      update();
    });
    if (!closed) throw Error('Close GUI · timeout.');
    log('Window ditutup · '+titleOf(owned));
  }
  function current() {
    if (owned && owned!==client.currentWindow) throw Error('GUI price · menu berganti atau ditutup.');
    return client.currentWindow;
  }
  return {waitFor,use,close,current,dispose() {
    client.removeListener('windowOpen',onOpen);
    client.removeListener('windowClose',onClose);
  }};
}

module.exports = {createGuiRun,validateGui,validateWindowFilters,matchesWindow,sinceDig};
