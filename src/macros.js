'use strict';

const { DatabaseSync } = require('node:sqlite');
const { mkdirSync } = require('node:fs');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { isDeepStrictEqual } = require('node:util');

const inventoryChanges = ['Item appears', 'Item disappears'];
const {appearanceTypes,departureTypes,nearbyTypes,validateNearby,matchesNearby} = require('./macro-nearby');
const blockInRange = require('./macro-world-checks').get('Block in range');
const {validateStill,createMotionHistory} = require('./macro-motion');
const {validateSign,matchesSign,createSignTracker,writeSign} = require('./macro-sign');
const {validateDialog,matchesDialog} = require('./macro-dialog');
const {serverBlockPackets,validateBlockBroken,matchesBlockBroken,observeBlockBreaks} = require('./macro-block-events');
const stateTriggerTypes = new Set(['Bot stops moving','Tool durability']);
const {worldEventTypes,dimension,validateWorldEvent,matchesWorldEvent} = require('./macro-world-events');
const proximityTypes = new Set([...nearbyTypes,'Block in range']);
const events = new Set(['Join', 'Timer', 'Schedule', 'Death', 'Damaged', 'Chat message', 'Player joins', 'Inventory full', 'Window opens', 'Sign opens', 'Dialog opens', 'Block broken', ...inventoryChanges, ...proximityTypes, ...worldEventTypes, ...stateTriggerTypes]);
const stopEvents = new Set(['Death', 'Damaged', 'Chat message', 'Player joins', 'Inventory full', 'Window opens', 'Sign opens', 'Dialog opens', 'Block broken', ...inventoryChanges, ...proximityTypes, ...worldEventTypes, ...stateTriggerTypes]);
const ready = bot => bot.session?.booted && !bot.session.dead && bot.session.bot?.entity &&
  bot.session.bot.health > 0 && bot.session.bot.isAlive !== false;
const finite = (value, min, max) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
const matches = (value, filter) => String(value ?? '').toLowerCase().includes(String(filter ?? '').toLowerCase());
const {createGuiRun,validateGui,validateWindowFilters,matchesWindow} = require('./macro-gui');
const {itemName,validateInventoryEvent,observeInventory} = require('./macro-inventory-events');
const {createMiningRun,validateMining,heldItem,remainingDurability} = require('./macro-mining');
const {playerActions,validatePlayerAction,createControlRun,runPlayerAction} = require('./macro-actions');
const {inventoryActions,validateInventoryAction,runInventoryAction} = require('./macro-inventory-actions');
const {eatActions,validateEat,selectFood,allowedFood,eat} = require('./macro-eat');
const {validateCheck,validateInventoryFull,inventoryFull,validateLoop,validateVariable,convertValue,
  interpolate,evaluate,collect,repeat,createTaskLocks} = require('./macro-flow');
const idPattern = /^[a-zA-Z0-9_-]{1,80}$/;
const validChat = (text,limit = 250) => typeof text === 'string' && text.trim().length > 0 &&
  text.length <= limit && !/[\u0000-\u001f\u007f]/.test(text);

function nearbyKeys(client,type,config) {
  const keys = new Set();
  for (const entity of Object.values(client.entities ?? {})) {
    if (matchesNearby(client,entity,type,config)) keys.add(entity.uuid || entity);
  }
  return keys;
}

function proximityTransition(current,previous,leaving) {
  if (!previous) return [];
  const [before,after] = leaving ? [current,previous] : [previous,current];
  return [...after].filter(key=>!before.has(key));
}

function proximityStillRelevant(job) {
  const {proximity} = job.payload;
  const {type,config} = job.macro.trigger;
  const client = job.session.bot;
  if (type === 'Block in range') return blockInRange.test(config,client);
  const inside = nearbyKeys(client,type,config);
  const leaving = departureTypes.has(type);
  return proximity.some(key=>inside.has(key) !== leaving);
}

function proximityChangedMessage(type) {
  if (type === 'Block in range') return 'Blok pemicu sudah tidak berada dalam radius.';
  if (departureTypes.has(type)) return 'Entitas pemicu sudah kembali ke dalam radius.';
  return 'Entitas pemicu sudah tidak berada dalam radius.';
}

function stateTriggerValue(type,config,client,motion) {
  if (type === 'Bot stops moving') return motion.still(config);
  const remaining = remainingDurability(client,heldItem(client,config.hand),config.item);
  return remaining !== null && remaining <= config.remaining;
}

function stateChangedMessage(type) {
  return type === 'Bot stops moving' ? 'Bot kembali bergerak sebelum macro dimulai.' : 'Alat pemicu sudah berubah atau melewati ambang durability.';
}

function checkStateStops(job) {
  if (!job || job.controller.signal.aborted) return;
  const client = job.session.bot;
  if (!client) return;
  for (const {id,type,config} of job.macro.stops) {
    if (type === 'Bot stops moving') {
      const previous = job.motionStops.get(id);
      const still = job.motion.still(config);
      if (still !== null) job.motionStops.set(id,still);
      if (previous === false && still === true) job.controller.abort('Kondisi stop · '+type);
      if (job.controller.signal.aborted) return;
    }
    let left = false;
    if (departureTypes.has(type)) {
      const current = nearbyKeys(client,type,config);
      const previous = job.departureStops.get(id);
      job.departureStops.set(id,current);
      left = proximityTransition(current,previous,true).length > 0;
    }
    if ((type === 'Inventory full' && inventoryFull(client,config)) ||
        left || (type === 'Block in range' && blockInRange.test(config,client)) ||
        (appearanceTypes.has(type) && Object.values(client.entities ?? {}).some(entity=>
          matchesNearby(client,entity,type,config)))) {
      job.controller.abort('Kondisi stop · '+type);
      return;
    }
  }
}

function validate(macro,{allowCut = false} = {}) {
  if (!macro || typeof macro.id !== 'string' || !idPattern.test(macro.id) || typeof macro.name !== 'string' || !macro.name.trim() || macro.name.length > 120 ||
      !macro.assignment || !['allAccessible','explicit'].includes(macro.assignment.mode) ||
      !Array.isArray(macro.assignment.bots) || macro.assignment.bots.length > 100 ||
      macro.assignment.bots.some(bot => typeof bot !== 'string' || !bot.trim()) ||
      new Set(macro.assignment.bots).size !== macro.assignment.bots.length || !Array.isArray(macro.stops) || macro.stops.length > 30) {
    throw Error('Definisi macro tidak valid.');
  }
  let total = 0;
  let connected = true;
  const ids = new Set();
  function config(node) {
    if (typeof node?.id !== 'string' || !idPattern.test(node.id) || ids.has(node.id) || typeof node.type !== 'string' ||
        !node.config || typeof node.config !== 'object' || Array.isArray(node.config)) throw Error('Node tidak valid.');
    if (node.cut) {
      connected = false;
      if (!allowCut) throw Error('Jalur terputus · sambungkan kembali '+node.type+'.');
    }
    if ((node.type !== 'If' && ('yes' in node || 'no' in node)) ||
        (!['Repeat','For each','One at a time'].includes(node.type) && 'body' in node)) throw Error('Cabang node tidak valid.');
    ids.add(node.id);
    return node.config;
  }
  function event(node, allowed) {
    const c = config(node);
    if (!allowed.has(node.type)) throw Error(node.type + ' belum didukung runner Fase 1.');
    if (!finite(c.cooldown ?? 0, 0, 86400)) throw Error('Cooldown tidak valid.');
    if (node.type === 'Timer' && (!finite(c.seconds,1,86400) || !finite(c.jitter ?? 0,0,86400))) throw Error('Interval Timer tidak valid.');
    if (node.type === 'Schedule') {
      if (typeof c.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(c.time) ||
          typeof c.zone !== 'string' || !c.zone || c.zone.length > 128) throw Error('Jadwal tidak valid.');
      new Intl.DateTimeFormat('en', {timeZone:c.zone});
    }
    if (node.type === 'Tool durability') validateMining(node.type,c);
    if (node.type === 'Inventory full') validateInventoryFull(c);
    if (inventoryChanges.includes(node.type)) validateInventoryEvent(c);
    if (node.type === 'Window opens') validateWindowFilters(c);
    if (node.type === 'Sign opens') validateSign(c);
    if (node.type === 'Dialog opens') validateDialog(c);
    if (node.type === 'Block broken') validateBlockBroken(c);
    if (nearbyTypes.has(node.type)) validateNearby(node.type,c);
    if (node.type === 'Block in range' && !blockInRange.valid(c)) {
      throw Error('Block in range · isi Block ID dan radius bulat 1–32 blok.');
    }
    if (worldEventTypes.includes(node.type)) validateWorldEvent(node.type,c);
    if (node.type === 'Bot stops moving') validateStill(c);
    if (node.type === 'Damaged' && !finite(c.damage,0,2048)) throw Error('Batas damage tidak valid.');
    if (node.type === 'Player joins' && c.player != null && (typeof c.player !== 'string' || c.player.length > 64)) {
      throw Error('Nama pemain tidak valid.');
    }
    if (node.type === 'Chat message' && (!validChat(c.contains,4096) ||
        (c.sender != null && (typeof c.sender !== 'string' || c.sender.length > 64)))) throw Error('Periksa pencarian chat dan nama pengirim.');
  }
  function steps(list, depth, locked = false) {
    if (!Array.isArray(list) || depth > 8) throw Error('Cabang tidak valid.');
    for (const node of list) {
      const c = config(node);
      if (++total > 100) throw Error('Maksimum 100 step.');
      if (playerActions.has(node.type)) {
        validatePlayerAction(node.type,c);
        continue;
      }
      if (inventoryActions.has(node.type)) {
        validateInventoryAction(node.type,c);
        continue;
      }
      if (eatActions.has(node.type)) {
        validateEat(node.type,c);
        continue;
      }
      switch (node.type) {
        case 'Chat':
          if (!validChat(c.text)) throw Error('Pesan Chat tidak valid.');
          break;
        case 'Wait':
          if (!finite(c.seconds,1,1800)) throw Error('Wait harus antara 1 dan 1800 detik.');
          break;
        case 'Write on sign':
          validateSign(c,true);
          break;
        case 'Hold item':
        case 'Left click once':
        case 'Hold left click':
        case 'Release left click':
          validateMining(node.type,c);
          break;
        case 'Wait for':
        case 'Use GUI':
        case 'Close GUI':
          validateGui(node.type,c);
          break;
        case 'If':
          validateCheck(c);
          steps(node.yes,depth+1,locked);
          steps(node.no,depth+1,locked);
          break;
        case 'Repeat':
        case 'For each':
        case 'One at a time':
          if (locked && node.type === 'One at a time') throw Error('One at a time tidak dapat disarang.');
          validateLoop(node.type,c);
          steps(node.body,depth+1,locked || node.type === 'One at a time');
          break;
        case 'Set variable':
          validateVariable(c);
          if (c.source === 'Trigger chat' && macro.trigger.type !== 'Chat message') throw Error('Trigger chat memerlukan trigger Chat message.');
          break;
        default: throw Error(node.type + ' belum didukung runner Fase 1.');
      }
    }
  }
  event(macro.trigger,events);
  for (const stop of macro.stops) event(stop,stopEvents);
  steps(macro.steps,0);
  return connected;
}

function createMacros({manager, members, file = path.join('data','macros.sqlite'), interval = 250}) {
  mkdirSync(path.dirname(file), {recursive:true});
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS macros (owner TEXT, id TEXT, version INTEGER, body TEXT, PRIMARY KEY(owner,id));
    CREATE TABLE IF NOT EXISTS macro_runs (id INTEGER PRIMARY KEY, owner TEXT, macro TEXT, bot TEXT, mode TEXT, start INTEGER, finish INTEGER, state TEXT, log TEXT);
    CREATE INDEX IF NOT EXISTS macro_runs_owner ON macro_runs(owner,id DESC);
    CREATE TABLE IF NOT EXISTS macro_slots (owner TEXT, macro TEXT, bot TEXT, slot TEXT, PRIMARY KEY(owner,macro,bot,slot));
    CREATE TABLE IF NOT EXISTS macro_trigger_state (owner TEXT, macro TEXT, bot TEXT, full INTEGER, cooldown INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(owner,macro,bot));
    UPDATE macro_runs SET state='Interrupted', finish=unixepoch()*1000 WHERE state IN ('Queued','Running');
  `);
  const records = db.prepare('SELECT owner, id, version, body FROM macros');
  const write = db.prepare('INSERT INTO macros VALUES(?,?,?,?) ON CONFLICT(owner,id) DO UPDATE SET version=excluded.version, body=excluded.body');
  const find = db.prepare('SELECT version,body FROM macros WHERE owner=? AND id=?');
  const insertRun = db.prepare("INSERT INTO macro_runs(owner,macro,bot,mode,start,state,log) VALUES(?,?,?,?,?,'Queued','[]')");
  const updateRun = db.prepare('UPDATE macro_runs SET state=?,finish=?,log=? WHERE id=?');
  const claimSlot = db.prepare('INSERT OR IGNORE INTO macro_slots VALUES(?,?,?,?)');
  const access = (owner, bot) => members.owns({id:owner},bot);
  const assigned = (owner, macro, bot) => access(owner,bot) &&
    (macro.assignment.mode === 'allAccessible' || macro.assignment.bots.includes(bot.name));
  const targets = (owner, macro) => manager.list.filter(bot => assigned(owner,macro,bot));
  const attached = new Map();
  const queues = new Map();
  const running = new Map();
  const acquireTask = createTaskLocks();
  const readTrigger = db.prepare('SELECT full,cooldown FROM macro_trigger_state WHERE owner=? AND macro=? AND bot=?');
  const storeFull = db.prepare('INSERT INTO macro_trigger_state(owner,macro,bot,full) VALUES(?,?,?,?) ON CONFLICT(owner,macro,bot) DO UPDATE SET full=excluded.full');
  const storeCooldown = db.prepare('INSERT INTO macro_trigger_state(owner,macro,bot,cooldown) VALUES(?,?,?,?) ON CONFLICT(owner,macro,bot) DO UPDATE SET cooldown=excluded.cooldown');
  let definitions = [];
  let closing = false;
  function reload() {
    definitions = records.all().map(({owner,id,version,body}) => {
      try {
        const macro = JSON.parse(body);
        if (macro.id !== id) throw Error('ID macro tidak sesuai.');
        // Older editors saved disconnected drafts. Keep them editable, but never arm them.
        if (!validate(macro,{allowCut:true})) macro.auto = false;
        const schedule = macro.trigger.type === 'Schedule' && new Intl.DateTimeFormat('en-CA',{
          timeZone:macro.trigger.config.zone,year:'numeric',month:'2-digit',day:'2-digit',
          hour:'2-digit',minute:'2-digit',hourCycle:'h23',
        });
        return {owner,id,version,macro,schedule};
      } catch {
        // One malformed row must not disable every member's runner on boot.
        return {owner,id,version,problem:'Definisi tersimpan tidak valid. Auto dinonaktifkan.'};
      }
    });
  }
  reload();
  const keyOf = (owner, id) => JSON.stringify([owner,id]);
  function resetTrigger(owner,id) {
    const key = keyOf(owner,id);
    for (const entry of attached.values()) {
      entry.full.delete(key);
      entry.timers.delete(key);
      entry.samples.delete(key);
    }
    db.prepare('DELETE FROM macro_trigger_state WHERE owner=? AND macro=?').run(owner,id);
  }
  function online(bot,session) {
    const entry = attached.get(bot);
    return bot.session === session && ready(bot) && entry?.session === session &&
      !entry.dead && !entry.ended && !entry.awaitingPosition;
  }
  function discardQueued(bot,reason,match,state = 'Interrupted') {
    const queue = queues.get(bot);
    if (!queue) return;
    const keep = queue.filter(job => {
      if (!match(job)) return true;
      complete(job,state,reason);
      return false;
    });
    if (keep.length) queues.set(bot,keep);
    else queues.delete(bot);
  }
  function interrupt(bot,reason,match = () => true) {
    const active = running.get(bot);
    if (active && match(active)) active.controller.abort(reason);
    discardQueued(bot,reason,match);
  }
  const eventMatch = (node, type, payload) => node.type === type && (
    type === 'Damaged' ? payload.loss >= node.config.damage :
    type === 'Chat message' ? matches(payload.text,node.config.contains) && (!node.config.sender?.trim() ||
      payload.sender.toLowerCase() === node.config.sender.trim().toLowerCase()) :
    type === 'Player joins' ? matches(payload.player,node.config.player?.trim()) :
    type === 'Window opens' ? matchesWindow(payload.window,node.config) :
    type === 'Sign opens' ? matchesSign(node.config,payload.sign) :
    type === 'Dialog opens' ? matchesDialog(node.config,payload.dialog) :
    type === 'Block broken' ? matchesBlockBroken(node.config,payload.blocks) :
    worldEventTypes.includes(type) ? matchesWorldEvent(type,node.config,payload) :
    inventoryChanges.includes(type) ? payload.item === itemName(node.config.item) && payload.amount >= (node.config.amount ?? 1) : true
  );
  function dispatch(bot, type, payload = {}, checkStops = true) {
    if (closing || bot.session?.manual || (type !== 'Death' && !online(bot,bot.session))) return;
    const active = running.get(bot);
    if (checkStops && active?.macro.stops.some(stop => eventMatch(stop,type,payload))) active.controller.abort('Kondisi stop · ' + type);
    for (const {owner, macro} of definitions) {
      if (!macro?.auto || !assigned(owner,macro,bot) || !eventMatch(macro.trigger,type,payload)) continue;
      if (['Window opens','Sign opens','Dialog opens'].includes(type) && active?.owner === owner && active.macro.id === macro.id) continue;
      enqueueAuto(owner,macro,bot,payload);
    }
  }
  function enqueueAuto(owner, macro, bot, payload, slot) {
    // Reserve a schedule slot and cooldown only after the queue can accept work.
    if (!canEnqueue(owner,macro,bot,'Auto')) return false;
    const identity = [owner,macro.id,bot.name];
    const now = Date.now();
    const seconds = macro.trigger.config.cooldown || 0;
    if (seconds && now < (readTrigger.get(...identity)?.cooldown || 0)) return;
    if (slot && !claimSlot.run(...identity,slot).changes) return;
    if (seconds) storeCooldown.run(...identity,now+seconds*1000);
    return enqueue(owner,macro,bot,'Auto',payload);
  }
  function sampleObservedTrigger(entry,owner,macro,bot,blockSamples = new Map()) {
    const key = keyOf(owner,macro.id);
    const {type,config} = macro.trigger;
    const client = entry.session.bot;
    const previous = entry.samples.get(key);
    if (stateTriggerTypes.has(type)) {
      const current = stateTriggerValue(type,config,client,entry.motion);
      if (current !== null) entry.samples.set(key,current);
      if (current === true && previous === false) enqueueAuto(owner,macro,bot,{stateEdge:true});
      return;
    }
    if (type === 'Block in range') {
      const filterKey = JSON.stringify([config.block.trim().toLowerCase().replace(/^minecraft:/,''),config.radius]);
      if (!blockSamples.has(filterKey)) blockSamples.set(filterKey,blockInRange.test(config,client));
      const current = blockSamples.get(filterKey);
      entry.samples.set(key,current);
      if (current && previous === false) enqueueAuto(owner,macro,bot,{proximity:true});
      return;
    }
    const current = nearbyKeys(client,type,config);
    entry.samples.set(key,current);
    const proximity = proximityTransition(current,previous,departureTypes.has(type));
    if (proximity.length) enqueueAuto(owner,macro,bot,{proximity});
  }
  function resetMotion(bot,entry) {
    entry.motion.reset();
    for (const key of entry.motionKeys) entry.samples.delete(key);
    running.get(bot)?.motionStops.clear();
  }
  function maybeAutoEat(bot,entry,now) {
    const {session}=entry;
    const setting=session.macroAutoEat;
    if (!setting) return;
    if (!access(setting.owner,bot)) {
      entry.meal?.controller.abort();
      session.macroAutoEat=undefined;
      return;
    }
    if (!setting.enabled || entry.meal || running.has(bot) || queues.has(bot) || now<(entry.nextMeal ?? 0)) return;
    const client=session.bot;
    const fisher=session.fishingEnabled ? session.fisher : null;
    const eligible=(allowFisherUse=false)=>online(bot,session) && !session.manual && access(setting.owner,bot) &&
      session.macroAutoEat===setting && !client.currentWindow && !client.macroDialog?.read() &&
      !entry.sign.read() && !!client.inventory && !client.inventory.selectedItem && !client.targetDigBlock &&
      (allowFisherUse || !client.usingHeldItem) && Number.isFinite(client.food) && client.food<=setting.food;
    // A fisherman can be actively casting when the check runs. Pause it first,
    // and make all inventory checks again after its current work has stopped.
    if (!eligible(!!fisher)) return;
    const food=selectFood(client,setting.foodItem);
    if (!food) return;
    const controller=new AbortController();
    entry.meal={controller,done:undefined};
    session.macroEating=true;
    entry.nextMeal=now+1500;
    entry.meal.done=(async ()=>{
      if (fisher) {
        fisher.wake();
        await fisher.idle();
        if (session.bot===client && client.usingHeldItem && !session.manual && !controller.signal.aborted) client.deactivateItem();
      }
      if (eligible()) {
        const current=selectFood(client,setting.foodItem);
        if (current) await eat(client,current,controller.signal,eligible);
      }
    })().catch(error=>{
      if (!controller.signal.aborted) console.error('[macro auto eat]',error.message);
    }).finally(()=>{
      entry.meal=undefined;
      session.macroEating=false;
      if (!closing) pump(bot);
    });
  }
  function attach(bot) {
    const session = bot.session;
    const client = session.bot;
    const listeners = [];
    const on = (name, action, emitter = client, prepend = false) => {
      const handler = (...args) => {
        if (closing || attached.get(bot) !== entry || entry.ended || bot.session !== session) return;
        action(...args);
      };
      if (prepend) emitter.prependListener(name,handler);
      else emitter.on(name,handler);
      listeners.push([emitter,name,handler]);
    };
    const inventory = client.inventory?.items && observeInventory(client.inventory,(type,payload) => {
      if (online(bot,session)) dispatch(bot,type,payload);
    });
    const blocks = observeBlockBreaks(client,blocks=>dispatch(bot,'Block broken',{blocks}));
    session.stopMacros = () => {
      entry.samples.clear();
      entry.sign.clear();
      client.macroDialog?.clear();
      blocks.clear();
      resetMotion(bot,entry);
      pendingWorld = null;
      interrupt(bot,'Kontrol manual mengambil alih.',job => job.session === session);
      entry.meal?.controller.abort();
      return Promise.all([running.get(bot)?.done,entry.meal?.done]);
    };
    const entry = {session, full:new Map(), timers:new Map(), samples:new Map(), motionKeys:new Set(),
      motion:createMotionHistory(), sign:createSignTracker(client),remove() {
      delete session.stopMacros;
      this.meal?.controller.abort();
      inventory?.close();
      for (const [emitter,name,action] of listeners) emitter.removeListener(name,action);
    }};
    let currentDimension = dimension(client.game?.dimension);
    let period = null;
    let pendingWorld = null;
    let beforePosition;
    function dispatchWorldWhenReady() {
      if (!pendingWorld || !online(bot,session)) return;
      const payload = pendingWorld;
      pendingWorld = null;
      // The transition's stop conditions were evaluated before invalidating the previous run.
      dispatch(bot,'World change',payload,false);
    }
    let health = client.health;
    on('health', () => {
      if (client.health < health) dispatch(bot,'Damaged',{loss:health-client.health});
      health = client.health;
    });
    on('death', () => {
      entry.meal?.controller.abort();
      entry.dead = true;
      entry.sign.clear();
      blocks.clear();
      entry.samples.clear();
      resetMotion(bot,entry);
      period = null;
      pendingWorld = null;
      interrupt(bot,'Bot mati.');
      dispatch(bot,'Death');
    });
    on('spawn', () => {
      entry.dead = false;
      health = client.health;
      inventory?.reset();
      dispatchWorldWhenReady();
    });
    on('respawn', () => {
      entry.meal?.controller.abort();
      entry.awaitingPosition = true;
      entry.sign.clear();
      blocks.clear();
      entry.samples.clear();
      resetMotion(bot,entry);
      period = null;
      interrupt(bot,'Bot berpindah lokasi saat respawn.',job =>
        !(entry.dead && job.mode === 'Auto' && job.macro.trigger.type === 'Death'));
    });
    on('end', () => {
      entry.meal?.controller.abort();
      entry.ended = true;
      interrupt(bot,'Bot terputus.');
    });
    on('game', () => {
      const from = currentDimension;
      const to = dimension(client.game?.dimension);
      if (!to || from === to) return;
      currentDimension = to;
      if (!from) return;
      entry.meal?.controller.abort();
      entry.sign.clear();
      client.macroDialog?.clear();
      blocks.clear();
      entry.samples.clear();
      resetMotion(bot,entry);
      period = null;
      entry.awaitingPosition = !!client._client;
      const payload = {from,to};
      pendingWorld = !entry.dead && !session.manual ? payload : null;
      const active = running.get(bot);
      const configuredStop = active?.macro.stops.some(stop=>eventMatch(stop,'World change',payload));
      // Runs from the previous dimension are invalid, even without an explicit stop.
      interrupt(bot,configuredStop ? 'Kondisi stop · World change' : 'Dimensi berubah.',
        job => !(entry.dead && job.mode === 'Auto' && job.macro.trigger.type === 'Death'));
    });
    on('time', () => {
      const tick = client.time?.timeOfDay;
      if (!online(bot,session) || !Number.isInteger(tick) || tick < 0 || tick >= 24000) return;
      const next = tick < 13000 ? 'Day' : 'Night';
      const previous = period;
      period = next;
      if (previous && next !== previous) dispatch(bot,'Night / day',{period:next});
    });
    if (client._client) {
      for (const name of serverBlockPackets) {
        on(name,blocks.begin,client._client,true);
        on(name,blocks.flush,client._client);
      }
      // Mineflayer's signOpen event omits the front/back bit from the protocol.
      on('open_sign_entity',packet=>{
        if (!online(bot,session) || session.manual) return;
        const sign = entry.sign.open(packet);
        if (sign) {
          entry.meal?.controller.abort();
          dispatch(bot,'Sign opens',{sign});
        }
      },client._client);
      // The protocol's position packet can be relative. Measure the resolved delta
      // around Mineflayer's handler, excluding normal walking and spawn placement.
      on('position',()=>{beforePosition = client.entity?.position?.clone();},client._client,true);
      on('position',()=>{
        const previous = beforePosition;
        beforePosition = undefined;
        if (entry.awaitingPosition) {
          entry.awaitingPosition = false;
          dispatchWorldWhenReady();
          return;
        }
        const distance = previous && client.entity?.position?.distanceTo(previous);
        if (Number.isFinite(distance) && distance >= 1 && !entry.dead && !pendingWorld) {
          entry.sign.clear();
          resetMotion(bot,entry);
          dispatch(bot,'Teleported',{distance,world:currentDimension});
        }
      },client._client);
    }
    on('move',()=>{
      if (!beforePosition && online(bot,session) && !session.manual) entry.motion.record(client.entity?.position);
    });
    on('windowOpen', window => {
      entry.meal?.controller.abort();
      entry.sign.clear();
      if (window === client.currentWindow && online(bot,session)) dispatch(bot,'Window opens',{window});
    });
    on('macroDialogOpen',dialog=>{
      entry.meal?.controller.abort();
      entry.sign.clear();
      if (!session.manual) dispatch(bot,'Dialog opens',{dialog});
      else client.macroDialog?.clear();
    });
    on('blockUpdate',(oldBlock,newBlock)=>{
      entry.sign.blockChanged(oldBlock,newBlock);
      blocks.observe(oldBlock,newBlock);
    });
    on('chunkColumnUnload',blocks.clear);
    on('playerJoined', player => dispatch(bot,'Player joins',{player:player.username}));
    on('entitySpawn', entity => {
      const active = running.get(bot);
      const stop = active?.macro.stops.find(({type,config}) =>
        appearanceTypes.has(type) && matchesNearby(client,entity,type,config));
      if (stop) {
        active.controller.abort('Kondisi stop · '+stop.type);
      }
    });
    on('messagestr', (text, position, json, sender) => {
      if (!sender || sender === client.player?.uuid || typeof text !== 'string' || text.length > 12000) return;
      const author = Object.values(client.players ?? {}).find(player => player?.uuid === sender);
      if (!author?.username || manager.list.some(instance => instance.session?.bot?.username === author.username)) return;
      dispatch(bot,'Chat message',{text,sender:author.username});
    });
    attached.set(bot,entry);
    dispatch(bot,'Join');
    return entry;
  }
  function tick() {
    for (const [bot, entry] of attached) {
      if (manager.list.includes(bot) && bot.session === entry.session && !entry.session.dead) continue;
      entry.remove();
      attached.delete(bot);
      interrupt(bot,'Sesi berubah.',job => job.session === entry.session);
    }
    const now = Date.now();
    for (const bot of queues.keys()) {
      discardQueued(bot,'Antrean kedaluwarsa atau sesi berubah.',job =>
        now-job.at > 120000 || bot.session !== job.session || !manager.list.includes(bot));
    }
    for (const bot of manager.list) {
      if (!ready(bot)) continue;
      const entry = attached.get(bot) || attach(bot);
      if (entry.ended || entry.dead || entry.awaitingPosition) continue;
      if (bot.session.manual) {
        entry.meal?.controller.abort();
        entry.sign.clear();
        entry.session.bot.macroDialog?.clear();
        entry.samples.clear();
        resetMotion(bot,entry);
        interrupt(bot,'Kontrol manual mengambil alih.');
        continue;
      }
      if (entry.meal && bot.session.macroAutoEat && !access(bot.session.macroAutoEat.owner,bot)) entry.meal.controller.abort();
      if (running.has(bot) || queues.has(bot)) interrupt(bot,'Akses bot dicabut.',job=>!access(job.owner,bot));
      entry.motion.record(entry.session.bot.entity.position);
      entry.sign.read();
      const active = running.get(bot);
      checkStateStops(active);
      const observedKeys = new Set();
      const motionKeys = new Set();
      const blockSamples = new Map();
      for (const {owner,macro,version,schedule} of definitions) {
        if (!macro?.auto || !assigned(owner,macro,bot)) continue;
        const {type,config:c} = macro.trigger;
        const key = keyOf(owner,macro.id);
        if (proximityTypes.has(type) || stateTriggerTypes.has(type)) {
          observedKeys.add(key);
          if (type === 'Bot stops moving') motionKeys.add(key);
          sampleObservedTrigger(entry,owner,macro,bot,blockSamples);
        } else if (type === 'Inventory full') {
          const full = inventoryFull(entry.session.bot,c);
          let prior = entry.full.get(key);
          const identity = [owner,macro.id,bot.name];
          if (prior === undefined) prior = readTrigger.get(...identity)?.full ?? null;
          const fire = full && (prior === null ? c.fireAlreadyFull !== false : prior === 0);
          if (fire && (queues.get(bot)?.length ?? 0) >= 10) continue;
          if (prior !== Number(full)) storeFull.run(...identity,Number(full));
          entry.full.set(key,Number(full));
          if (fire) enqueueAuto(owner,macro,bot,{});
        } else if (type === 'Timer') {
          const timer = entry.timers.get(key);
          const delay = (c.seconds + Math.random() * (c.jitter || 0)) * 1000;
          if (timer?.version !== version) entry.timers.set(key,{version,at:now+delay});
          else if (now >= timer.at) { timer.at = now+delay; enqueueAuto(owner,macro,bot,{}); }
        } else if (type === 'Schedule') {
          const parts = schedule.formatToParts(now);
          const date = Object.fromEntries(parts.map(({type,value})=>[type,value]));
          if (date.hour+':'+date.minute === c.time) {
            enqueueAuto(owner,macro,bot,{},[date.year,date.month,date.day,c.zone,c.time].join(':'));
          }
        }
      }
      for (const key of entry.samples.keys()) if (!observedKeys.has(key)) entry.samples.delete(key);
      entry.motionKeys = motionKeys;
      pump(bot);
      maybeAutoEat(bot,entry,now);
    }
  }
  function complete(job,state,message) {
    if (message) job.log.push(message);
    updateRun.run(state,Date.now(),JSON.stringify(job.log),job.id);
  }
  function canEnqueue(owner,macro,bot,mode) {
    const queue = queues.get(bot) || [];
    const entry = attached.get(bot);
    return !closing && !!bot.session && !bot.session.manual && !(entry?.session === bot.session && entry.ended) &&
      (mode === 'Auto' || ready(bot)) && queue.length < 10 &&
      !(mode === 'Auto' && queue.some(job => job.owner === owner && job.macro.id === macro.id && job.mode === mode));
  }
  function enqueue(owner,macro,bot,mode,payload = {}) {
    if (!canEnqueue(owner,macro,bot,mode)) return false;
    const queue = queues.get(bot) || [];
    const id = Number(insertRun.run(owner,macro.id,bot.name,mode,Date.now()).lastInsertRowid);
    queue.push({id,owner,macro,bot,session:bot.session,mode,payload,log:[], at:Date.now(), controller:new AbortController()});
    queues.set(bot,queue);
    pump(bot);
    return id;
  }
  function pump(bot) {
    if (closing || running.has(bot) || !online(bot,bot.session) || bot.session.manual || attached.get(bot).meal) return;
    const queue = queues.get(bot);
    while (queue?.length) {
      const job = queue.shift();
      const saved = definitions.find(row=>row.owner === job.owner && row.id === job.macro.id)?.macro;
      if (job.payload.window && job.payload.window !== job.session.bot?.currentWindow) {
        complete(job,'Interrupted','Menu pemicu sudah tertutup atau diganti.');
        continue;
      }
      if (!saved || !online(bot,job.session) || !assigned(job.owner,saved,bot) ||
          Date.now()-job.at > 120000 || (job.mode === 'Auto' && !saved.auto)) {
        complete(job,'Interrupted','Antrian kedaluwarsa atau akses berubah.');
        continue;
      }
      if (job.mode === 'Auto' && job.macro.trigger.type === 'Inventory full' &&
          !inventoryFull(job.session.bot,job.macro.trigger.config)) {
        complete(job,'Interrupted','Inventory sudah tidak penuh.');
        continue;
      }
      if (job.payload.proximity && !proximityStillRelevant(job)) {
        complete(job,'Interrupted',proximityChangedMessage(job.macro.trigger.type));
        continue;
      }
      job.motion = attached.get(bot).motion;
      job.sign = attached.get(bot).sign;
      job.motionStops = new Map();
      if (job.payload.sign && job.sign.read() !== job.payload.sign) {
        complete(job,'Interrupted','Editor papan tanda pemicu sudah berganti atau ditutup.');
        continue;
      }
      if (job.payload.dialog && job.session.bot.macroDialog?.read() !== job.payload.dialog) {
        complete(job,'Interrupted','Dialog pemicu sudah berganti atau ditutup.');
        continue;
      }
      if (job.payload.stateEdge && stateTriggerValue(job.macro.trigger.type,job.macro.trigger.config,job.session.bot,job.motion) !== true) {
        complete(job,'Interrupted',stateChangedMessage(job.macro.trigger.type));
        continue;
      }
      job.departureStops = new Map();
      running.set(bot,job);
      job.done = execute(job).finally(() => {
        running.delete(bot);
        if (closing && !running.size) db.close();
        else if (!closing) pump(bot);
      })
        .catch(error => console.error('[macros]',error.message));
      break;
    }
    if (!queue?.length) queues.delete(bot);
  }
  async function execute(job) {
    const {bot,session,macro,controller} = job;
    const timeout = setTimeout(() => controller.abort('Batas waktu run tercapai.'),1800000);
    const vars = new Map();
    // Track chat-derived text across assignments and nested iteration bindings.
    const chatVars = new Set();
    let dispatched = 0;
    let pendingFull = job.mode === 'Auto' && macro.trigger.type === 'Inventory full';
    let pendingProximity = !!job.payload.proximity;
    let gui, mining, controls;
    let pendingStateEdge = !!job.payload.stateEdge;
    let pendingSign = job.payload.sign;
    let pendingDialog = job.payload.dialog;
    const condition = config => evaluate(config,session.bot,vars,job.motion,job.sign);
    function stepLog(message) {
      job.log.push(message);
      if (job.log.length > 250) job.log.shift();
      updateRun.run('Running',null,JSON.stringify(job.log),job.id);
    }
    function check() {
      controller.signal.throwIfAborted();
      if (!online(bot,session) || session.manual || !manager.list.includes(bot) || !assigned(job.owner,macro,bot)) {
        throw Error('Bot offline atau akses berubah.');
      }
      checkStateStops(job);
      controller.signal.throwIfAborted();
    }
    function beforeAction(consume = true) {
      check();
      // The bag may have emptied while waiting for a lease or chat cooldown.
      // After the first action a successful sale can itself empty the bag.
      if (pendingFull && !inventoryFull(session.bot,macro.trigger.config)) {
        controller.abort('Inventory sudah tidak penuh.');
        controller.signal.throwIfAborted();
      }
      if (pendingProximity && !proximityStillRelevant(job)) {
        controller.abort(proximityChangedMessage(macro.trigger.type));
        controller.signal.throwIfAborted();
      }
      if (pendingStateEdge && stateTriggerValue(macro.trigger.type,macro.trigger.config,session.bot,job.motion) !== true) {
        controller.abort(stateChangedMessage(macro.trigger.type));
        controller.signal.throwIfAborted();
      }
      if (pendingSign && job.sign.read() !== pendingSign) {
        controller.abort('Editor papan tanda pemicu sudah berganti atau ditutup.');
        controller.signal.throwIfAborted();
      }
      if (pendingDialog && session.bot.macroDialog?.read() !== pendingDialog) {
        controller.abort('Dialog pemicu sudah berganti atau ditutup.');
        controller.signal.throwIfAborted();
      }
      if (!consume) return;
      pendingFull = false;
      pendingProximity = false;
      pendingStateEdge = false;
      pendingSign = undefined;
      pendingDialog = undefined;
    }
    async function run(list) {
      for (const node of list) {
        check();
        if (node.cut) return false;
        if (++dispatched > 1000) throw Error('Batas 1000 langkah per run terlampaui.');
        stepLog(node.type);
        const c = node.config;
        if (playerActions.has(node.type)) {
          if (mining?.isHeld() && !node.type.startsWith('Release ')) {
            throw Error(node.type+' · lepaskan klik kiri sebelum memakai kontrol bot.');
          }
          controls ??= createControlRun(session.bot,controller);
          await runPlayerAction(node.type,c,session.bot,vars,controls,controller.signal,beforeAction,check);
          continue;
        }
        if (inventoryActions.has(node.type)) {
          if (controls?.isUsingItem() || mining?.isHeld()) throw Error(node.type+' · lepaskan klik yang sedang ditahan.');
          await runInventoryAction(node.type,c,session.bot,controller.signal,check,beforeAction,stepLog,
            ()=>online(bot,session) && !session.manual && manager.list.includes(bot) && assigned(job.owner,macro,bot));
          continue;
        }
        if (eatActions.has(node.type)) {
          const foodItem=itemName(c.foodItem);
          if (node.type==='Enable auto eat' && foodItem && !allowedFood(session.bot,foodItem)) {
            throw Error('Enable auto eat · item bukan makanan yang didukung.');
          }
          beforeAction();
          session.macroAutoEat={owner:job.owner,enabled:node.type==='Enable auto eat',food:c.food,foodItem};
          continue;
        }
        if (node.type === 'Wait') await sleep(c.seconds*1000,null,{signal:controller.signal});
        if (node.type === 'Write on sign') {
          if (mining?.isHeld() || session.bot.targetDigBlock) throw Error('Write on sign · lepaskan klik kiri terlebih dahulu.');
          await writeSign(session.bot,job.sign,c,job.payload.sign,controller.signal,check,beforeAction);
        }
        if (node.type === 'Hold item' || node.type === 'Hold left click') {
          if (controls?.isUsingItem()) throw Error(node.type+' · lepaskan klik kanan terlebih dahulu.');
          beforeAction();
        }
        if (node.type === 'Hold item') await mining.equip({...c,item:interpolate(c.item,vars)});
        if (node.type === 'Hold left click') mining.start({...c,target:interpolate(c.target,vars)});
        if (node.type === 'Left click once') {
          if (controls?.isUsingItem()) throw Error('Left click once · lepaskan klik kanan terlebih dahulu.');
          await mining.clickOnce({...c,target:interpolate(c.target,vars)},beforeAction);
        }
        if (node.type === 'Release left click') await mining.release();
        if (node.type === 'Wait for') await gui.waitFor(c);
        if (node.type === 'Use GUI') await gui.use(c);
        if (node.type === 'Close GUI') await gui.close(c);
        if (node.type === 'Chat') {
          let fromChat = false;
          const text = interpolate(c.text,vars,name => { if (chatVars.has(name)) fromChat = true; });
          if (!validChat(text,session.bot.supportFeature?.('lessCharsInChat') ? 100 : 250)) throw Error('Hasil Chat tidak valid.');
          if (fromChat && text.trimStart().startsWith('/')) throw Error('Chat pemain tidak boleh digunakan dalam perintah.');
          for (let delay = bot.chatCooldownRemaining(); delay > 0; delay = bot.chatCooldownRemaining()) {
            await sleep(delay,null,{signal:controller.signal});
            check();
          }
          beforeAction();
          const sent = bot.sendChat(text);
          if (!sent.ok) throw Error(sent.error);
        }
        if (node.type === 'Set variable') {
          let fromChat = c.source === 'Trigger chat';
          const raw = fromChat ? job.payload.text : typeof c.value !== 'string' ? c.value :
            interpolate(c.value,vars,name => { if (chatVars.has(name)) fromChat = true; });
          vars.set(c.name,convertValue(raw,c.valueType));
          if (fromChat) chatVars.add(c.name);
          else chatVars.delete(c.name);
        }
        if (node.type === 'If') {
          const yes = condition(c);
          stepLog(yes ? 'Yes' : 'No');
          if (!await run(yes ? node.yes : node.no)) return false;
        }
        if (node.type === 'Repeat' && !await repeat(c,() => run(node.body),condition,check,stepLog)) return false;
        if (node.type === 'For each') {
          const entries = collect(session.bot,c);
          const outerValue = vars.get(c.binding);
          const hasOuter = vars.has(c.binding);
          const outerChat = chatVars.has(c.binding);
          try {
            for (const [index,value] of entries.entries()) {
              check();
              vars.set(c.binding,value);
              chatVars.delete(c.binding);
              stepLog('For each · '+(index+1)+' / '+entries.length+' · '+c.binding);
              if (!await run(node.body)) return false;
            }
          } finally {
            if (hasOuter) vars.set(c.binding,outerValue);
            else vars.delete(c.binding);
            if (outerChat) chatVars.add(c.binding);
            else chatVars.delete(c.binding);
          }
        }
        if (node.type === 'One at a time') {
          if (mining?.isHeld()) throw Error('Lepaskan klik kiri sebelum menunggu giliran.');
          if (controls?.isHeld()) throw Error('Lepaskan input yang ditahan sebelum menunggu giliran.');
          const task = c.task.trim();
          const key = JSON.stringify([job.owner,bot.server?.host?.toLowerCase(),bot.server?.port,task]);
          stepLog('Menunggu giliran · '+task);
          const releaseTask = await acquireTask(key,c.timeout,controller.signal);
          try {
            check();
            stepLog('Giliran mulai · '+task);
            if (!await run(node.body)) return false;
          } finally {
            try {
              try { controls?.releaseAll(); }
              finally { await mining?.release(false); }
            }
            finally { releaseTask(); }
            stepLog('Giliran selesai · '+task);
          }
        }
      }
      return true;
    }
    try {
      updateRun.run('Running',null,'[]',job.id);
      check();
      function hasSteps(list, types) {
        return list.some(step => types.includes(step.type) ||
          (step.yes && (hasSteps(step.yes,types) || hasSteps(step.no,types))) ||
          (step.body && hasSteps(step.body,types)));
      }
      if (hasSteps(macro.steps,['Wait for','Use GUI','Close GUI','Write on sign','Hold item','Hold left click','Left click once',...playerActions,...inventoryActions,...eatActions])) {
        session.macroControl = true;
        if (session.fisher) {
          session.fisher.wake();
          await session.fisher.idle();
          check();
        }
      }
      if (hasSteps(macro.steps,['Wait for','Use GUI','Close GUI'])) {
        gui = createGuiRun(session.bot,controller.signal,beforeAction,stepLog,job.payload.window);
      }
      if (macro.stops.some(stop => stop.type === 'Tool durability') ||
          hasSteps(macro.steps,['Hold item','Hold left click','Release left click','Left click once'])) {
        mining = createMiningRun(session.bot,controller,check,stepLog,macro.stops);
        mining.checkDurability();
      }
      const connected = await run(macro.steps);
      check();
      controls?.releaseAll();
      await mining?.release(false);
      check();
      complete(job,connected ? 'Completed' : 'Failed',connected ? null : 'Jalur terputus.');
    } catch (error) {
      complete(job,controller.signal.aborted ? 'Stopped' : 'Failed',
        controller.signal.aborted ? String(controller.signal.reason) : String(error.message));
    } finally {
      try {
        try { controls?.dispose(); }
        finally {
          gui?.dispose();
          await mining?.dispose();
        }
      } finally {
        session.macroControl = false;
        clearTimeout(timeout);
      }
    }
  }
  function stop(owner,id,botName,mode) {
    const match = job => job.owner === owner && job.macro.id === id &&
      (!botName || job.bot.name === botName) && (!mode || job.mode === mode);
    for (const job of running.values()) {
      if (match(job)) job.controller.abort('Dihentikan dari dashboard.');
    }
    for (const bot of queues.keys()) discardQueued(bot,'Dikeluarkan dari antrean.',match,'Stopped');
  }
  function runTick() {
    try { tick(); } catch (error) { console.error('[macros]',error.message); }
  }
  runTick();
  const timer = setInterval(runTick,interval).unref();
  return {
    list(owner) {
      return {
        macros:definitions.filter(row => row.owner === owner && row.macro).map(row => ({...row.macro,version:row.version})),
        problems:definitions.filter(row => row.owner === owner && row.problem).map(({id,problem})=>({id,problem})),
        runs:db.prepare('SELECT * FROM macro_runs WHERE owner=? ORDER BY id DESC LIMIT 100').all(owner)
          .filter(row => manager.list.some(bot => bot.name === row.bot && access(owner,bot)))
          .map(row => ({...row,log:JSON.parse(row.log)})),
      };
    },
    mutate(owner, body) {
      if (!body || typeof body.id !== 'string' || !idPattern.test(body.id)) throw Error('ID macro tidak valid.');
      if ('bot' in body && (typeof body.bot !== 'string' || !body.bot.trim())) throw Error('Nama bot tidak valid.');
      const current = find.get(owner,body.id);
      if (body.action === 'save') {
        if ((current?.version || 0) !== (body.macro?.version || 0)) throw Error('Versi macro berubah. Muat ulang dashboard.');
        if (body.macro?.id !== body.id) throw Error('ID macro tidak sesuai.');
        const macro = {...body.macro,auto:body.macro.auto === true};
        validate(macro);
        const available = targets(owner,macro);
        if (!available.length || (macro.assignment.mode === 'explicit' && available.length !== new Set(macro.assignment.bots).size)) throw Error('Pilih bot yang dapat diakses.');
        delete macro.version;
        const version = (current?.version || 0)+1;
        const previous = definitions.find(row=>row.owner === owner && row.id === body.id)?.macro;
        write.run(owner,body.id,version,JSON.stringify(macro));
        reload();
        const observationChanged = previous?.auto !== macro.auto || !isDeepStrictEqual(previous?.trigger,macro.trigger) ||
          !isDeepStrictEqual(previous?.assignment,macro.assignment);
        if (current) {
          const changed = ['steps','stops','assignment','trigger'].some(key => !isDeepStrictEqual(previous?.[key],macro[key]));
          const oldTrigger = previous?.trigger;
          if (oldTrigger?.type !== macro.trigger.type || (macro.trigger.type === 'Inventory full' &&
              (oldTrigger.config.capacity !== macro.trigger.config.capacity ||
                itemName(oldTrigger.config.item) !== itemName(macro.trigger.config.item)))) resetTrigger(owner,body.id);
          if (changed) {
            for (const bot of new Set([...running.keys(),...queues.keys()])) {
              interrupt(bot,'Definisi macro berubah.',job => job.owner === owner && job.macro.id === body.id);
            }
          } else if (!macro.auto) stop(owner,body.id,null,'Auto');
        }
        if (observationChanged && (proximityTypes.has(macro.trigger.type) || stateTriggerTypes.has(macro.trigger.type))) {
          for (const [bot,entry] of attached) {
            const key = keyOf(owner,macro.id);
            entry.samples.delete(key);
            entry.motionKeys.delete(key);
            if (macro.auto && online(bot,entry.session) && !entry.session.manual && assigned(owner,macro,bot)) {
              if (macro.trigger.type === 'Bot stops moving') entry.motionKeys.add(key);
              sampleObservedTrigger(entry,owner,macro,bot);
            }
          }
        }
        return {macro:{...macro,version}};
      }
      if (!current) throw Error('Macro tidak ditemukan.');
      if (body.action === 'stop') {
        if (body.mode != null && (body.mode !== 'Test' || !body.bot)) throw Error('Pilih bot untuk menghentikan Test.');
        stop(owner,body.id,body.bot,body.mode);
        return {ok:true};
      }
      if ('version' in body && current.version !== body.version) throw Error('Versi macro berubah. Muat ulang dashboard.');
      if (body.action === 'delete') {
        stop(owner,body.id);
        db.prepare('DELETE FROM macros WHERE owner=? AND id=?').run(owner,body.id);
        db.prepare('DELETE FROM macro_slots WHERE owner=? AND macro=?').run(owner,body.id);
        resetTrigger(owner,body.id);
        reload();
        return {ok:true};
      }
      if (body.action === 'dry') {
        const candidate = body.macro;
        validate(candidate,{allowCut:true});
        if (candidate.id !== body.id || !targets(owner,candidate).length) throw Error('Pilih bot yang dapat diakses.');
        const trace = [];
        function walk(steps, prefix = '') {
          for (const step of steps) {
            if (step.cut) { trace.push(prefix+'Jalur terputus'); break; }
            trace.push(prefix+step.type);
            if (step.type === 'If') { walk(step.yes,prefix+'Yes · '); walk(step.no,prefix+'No · '); }
            if (step.body) walk(step.body,prefix+step.type+' · ');
          }
        }
        walk(candidate.steps);
        return {trace};
      }
      if (!['test','run'].includes(body.action)) throw Error('Aksi tidak valid.');
      const macro = JSON.parse(current.body);
      validate(macro);
      if (macro.id !== body.id) throw Error('ID macro tidak sesuai.');
      const available = targets(owner,macro).filter(bot => !body.bot || bot.name === body.bot);
      if (!available.length || (body.action === 'test' && (!body.bot || available.length !== 1))) throw Error('Pilih bot yang dapat diakses.');
      const runs = [], skipped = [];
      for (const bot of available) {
        const id = enqueue(owner,macro,bot,body.action === 'test' ? 'Test' : 'Manual');
        if (id) runs.push(id);
        else skipped.push(bot.name);
      }
      if (!runs.length) throw Error('Bot offline, dalam kontrol manual, atau antrean penuh.');
      return {runs,skipped};
    },
    close() {
      if (closing) return;
      closing = true;
      clearInterval(timer);
      for (const entry of attached.values()) entry.remove();
      for (const bot of new Set([...running.keys(),...queues.keys()])) interrupt(bot,'Worker berhenti.');
      // Database remains available for active jobs to finalize their status.
      if (!running.size) db.close();
    },
  };
}

module.exports = {createMacros};
