'use strict';

const { DatabaseSync } = require('node:sqlite');
const { mkdirSync } = require('node:fs');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');

const inventoryChanges = ['Item appears', 'Item disappears'];
const events = new Set(['Join', 'Timer', 'Schedule', 'Death', 'Damaged', 'Chat message', 'Player joins', 'Inventory full', 'Window opens', ...inventoryChanges]);
const stopEvents = new Set(['Death', 'Damaged', 'Chat message', 'Player joins', 'Player appears', 'Inventory full', 'Tool durability', 'Window opens', ...inventoryChanges]);
const ready = bot => bot.session?.booted && !bot.session.dead && bot.session.bot?.entity && bot.session.bot.health !== 0;
const finite = (value, min, max) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
const matches = (value, filter) => String(value ?? '').toLowerCase().includes(String(filter ?? '').toLowerCase());
const {createGuiRun,validateGui,validateWindowFilters,matchesWindow} = require('./macro-gui');
const {itemName,validateInventoryEvent,observeInventory} = require('./macro-inventory-events');
const {createMiningRun,validateMining} = require('./macro-mining');
const {validateCheck,validateInventoryFull,inventoryFull,validateLoop,interpolate,evaluate,collect,repeat,createTaskLocks} = require('./macro-flow');
const idPattern = /^[a-zA-Z0-9_-]{1,80}$/;

function nearbyPlayer(client, entity, config) {
  const position = client.entity?.position;
  return position && entity !== client.entity && entity?.type === 'player' && entity.username && entity.position &&
    matches(entity.username,config.player?.trim()) && position.distanceTo(entity.position) <= (config.radius ?? 16);
}

function checkStateStops(job) {
  if (!job || job.controller.signal.aborted) return;
  const client = job.session.bot;
  for (const {type,config} of job.macro.stops) {
    if ((type === 'Inventory full' && inventoryFull(client,config)) ||
        (type === 'Player appears' && Object.values(client.entities).some(entity => nearbyPlayer(client,entity,config)))) {
      job.controller.abort('Kondisi stop · '+type);
      return;
    }
  }
}

function validate(macro) {
  if (!macro || !idPattern.test(macro.id) || typeof macro.name !== 'string' || !macro.name.trim() || macro.name.length > 120 ||
      !macro.assignment || !['allAccessible','explicit'].includes(macro.assignment.mode) ||
      !Array.isArray(macro.assignment.bots) || macro.assignment.bots.length > 100 ||
      macro.assignment.bots.some(bot => typeof bot !== 'string') || !Array.isArray(macro.stops) || macro.stops.length > 30) {
    throw Error('Definisi macro tidak valid.');
  }
  let total = 0;
  const ids = new Set();
  function config(node) {
    if (typeof node?.id !== 'string' || !idPattern.test(node.id) || ids.has(node.id) ||
        !node.config || typeof node.config !== 'object' || Array.isArray(node.config)) throw Error('Node tidak valid.');
    ids.add(node.id);
    return node.config;
  }
  function event(node, allowed) {
    const c = config(node);
    if (!allowed.has(node.type)) throw Error(node.type + ' belum didukung runner Fase 1.');
    if (!finite(c.cooldown ?? 0, 0, 86400)) throw Error('Cooldown tidak valid.');
    if (node.type === 'Timer' && (!finite(c.seconds,1,86400) || !finite(c.jitter ?? 0,0,86400))) throw Error('Interval Timer tidak valid.');
    if (node.type === 'Schedule') {
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(c.time) || !c.zone) throw Error('Jadwal tidak valid.');
      new Intl.DateTimeFormat('en', {timeZone:c.zone});
    }
    if (node.type === 'Tool durability') validateMining(node.type,c);
    if (node.type === 'Inventory full') validateInventoryFull(c);
    if (inventoryChanges.includes(node.type)) validateInventoryEvent(c);
    if (node.type === 'Window opens') validateWindowFilters(c);
    if (node.type === 'Player appears' && (!finite(c.radius ?? 16,1,128) ||
        (c.player != null && (typeof c.player !== 'string' || c.player.length > 64)))) throw Error('Radius atau nama pemain tidak valid.');
    if (node.type === 'Damaged' && !finite(c.damage,0,2048)) throw Error('Batas damage tidak valid.');
    if (node.type === 'Chat message' && (typeof c.contains !== 'string' || !c.contains.trim())) throw Error('Isi pencarian chat.');
  }
  function steps(list, depth, locked = false) {
    if (!Array.isArray(list) || depth > 8) throw Error('Cabang tidak valid.');
    for (const node of list) {
      const c = config(node);
      if (++total > 100) throw Error('Maksimum 100 step.');
      switch (node.type) {
        case 'Chat':
          if (typeof c.text !== 'string' || !c.text.trim() || c.text.length > 250 || /[\r\n]/.test(c.text)) throw Error('Pesan Chat tidak valid.');
          break;
        case 'Wait':
          if (!finite(c.seconds,1,1800)) throw Error('Wait harus antara 1 dan 1800 detik.');
          break;
        case 'Hold item':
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
          if (!/^[a-zA-Z_][\w]{0,63}$/.test(c.name) || !['Manual','Trigger chat'].includes(c.source) ||
              !['Text','Number','Boolean'].includes(c.valueType)) throw Error('Sumber variabel belum didukung atau nama tidak valid.');
          break;
        default: throw Error(node.type + ' belum didukung runner Fase 1.');
      }
    }
  }
  event(macro.trigger,events);
  for (const stop of macro.stops) event(stop,stopEvents);
  steps(macro.steps,0);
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
  const timers = new Map();
  const readTrigger = db.prepare('SELECT full,cooldown FROM macro_trigger_state WHERE owner=? AND macro=? AND bot=?');
  const storeFull = db.prepare('INSERT INTO macro_trigger_state(owner,macro,bot,full) VALUES(?,?,?,?) ON CONFLICT(owner,macro,bot) DO UPDATE SET full=excluded.full');
  const storeCooldown = db.prepare('INSERT INTO macro_trigger_state(owner,macro,bot,cooldown) VALUES(?,?,?,?) ON CONFLICT(owner,macro,bot) DO UPDATE SET cooldown=excluded.cooldown');
  let definitions = [];
  let closing = false;
  function reload() { definitions = records.all().map(row => ({ ...row, macro:JSON.parse(row.body) })); }
  reload();
  const keyOf = (owner, id, bot) => JSON.stringify([owner,id,bot.name]);
  const online = (bot, session) => bot.session === session && ready(bot) && !attached.get(bot)?.dead;
  const eventMatch = (node, type, payload) => node.type === type && (
    type === 'Damaged' ? payload.loss >= node.config.damage :
    type === 'Chat message' ? matches(payload.text,node.config.contains) && matches(payload.sender,node.config.sender) :
    type === 'Player joins' ? matches(payload.player,node.config.player) :
    type === 'Window opens' ? matchesWindow(payload.window,node.config) :
    inventoryChanges.includes(type) ? payload.item === itemName(node.config.item) && payload.amount >= (node.config.amount ?? 1) : true
  );
  function dispatch(bot, type, payload = {}) {
    const active = running.get(bot);
    if (active?.macro.stops.some(stop => eventMatch(stop,type,payload))) active.controller.abort('Kondisi stop · ' + type);
    for (const {owner, macro} of definitions) {
      if (!macro.auto || !assigned(owner,macro,bot) || !eventMatch(macro.trigger,type,payload)) continue;
      if (type === 'Window opens' && active?.owner === owner && active.macro.id === macro.id) continue;
      enqueueAuto(owner,macro,bot,payload);
    }
  }
  function enqueueAuto(owner, macro, bot, payload) {
    const identity = [owner,macro.id,bot.name];
    const now = Date.now();
    const seconds = macro.trigger.config.cooldown || 0;
    if (seconds && now < (readTrigger.get(...identity)?.cooldown || 0)) return;
    // Reserve the cooldown before the queued action can send a packet.
    if (seconds) storeCooldown.run(...identity,now+seconds*1000);
    enqueue(owner,macro,bot,'Auto',payload);
  }
  function attach(bot) {
    const session = bot.session;
    const client = session.bot;
    const listeners = [];
    const on = (name, action) => { client.on(name,action); listeners.push([name,action]); };
    const inventory = client.inventory?.items && observeInventory(client.inventory,(type,payload) => {
      if (online(bot,session)) dispatch(bot,type,payload);
    });
    const entry = {session, full:new Map(), remove() {
      inventory?.close();
      for (const [name,action] of listeners) client.removeListener(name,action);
    }};
    let health = client.health;
    on('health', () => {
      if (client.health < health) dispatch(bot,'Damaged',{loss:health-client.health});
      health = client.health;
    });
    on('death', () => {
      entry.dead = true;
      running.get(bot)?.controller.abort('Bot mati.');
      dispatch(bot,'Death');
    });
    on('spawn', () => { entry.dead = false; health = client.health; inventory?.reset(); });
    on('end', () => running.get(bot)?.controller.abort('Bot terputus.'));
    on('game', () => {
      if (entry.dimension !== client.game.dimension) running.get(bot)?.controller.abort('Dimensi berubah.');
      entry.dimension = client.game.dimension;
    });
    entry.dimension = client.game?.dimension;
    on('windowOpen', window => {
      if (window === client.currentWindow && online(bot,session)) dispatch(bot,'Window opens',{window});
    });
    on('playerJoined', player => dispatch(bot,'Player joins',{player:player.username}));
    on('entitySpawn', entity => {
      const active = running.get(bot);
      if (active?.macro.stops.some(({type,config}) => type === 'Player appears' && nearbyPlayer(client,entity,config))) {
        active.controller.abort('Kondisi stop · Player appears');
      }
    });
    on('messagestr', (text, position, json, sender) => {
      if (!sender || sender === client.player?.uuid || !Object.values(client.players).some(player => player.uuid === sender)) return;
      const author = Object.values(client.players).find(player => player.uuid === sender);
      if (manager.list.some(instance => instance.session?.bot?.username === author.username)) return;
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
      const active = running.get(bot);
      if (active?.session === entry.session) active.controller.abort('Sesi berubah.');
      const pending = [];
      for (const job of queues.get(bot) || []) {
        if (job.session === entry.session) complete(job,'Interrupted','Sesi berubah.');
        else pending.push(job);
      }
      if (pending.length) queues.set(bot,pending);
      else queues.delete(bot);
    }
    const now = Date.now();
    for (const bot of manager.list) {
      if (!ready(bot)) continue;
      const entry = attached.get(bot) || attach(bot);
      const active = running.get(bot);
      if (active && !access(active.owner,bot)) active.controller.abort('Akses bot dicabut.');
      if (active && bot.session.manual) active.controller.abort('Kontrol manual mengambil alih.');
      checkStateStops(active);
      for (const {owner,macro,version} of definitions) {
        if (!macro.auto || !assigned(owner,macro,bot)) continue;
        const {type,config:c} = macro.trigger;
        const key = keyOf(owner,macro.id,bot);
        if (type === 'Inventory full') {
          const full = inventoryFull(entry.session.bot,c);
          let prior = entry.full.get(key);
          const identity = [owner,macro.id,bot.name];
          if (prior === undefined) prior = readTrigger.get(...identity)?.full ?? null;
          if (prior !== Number(full)) storeFull.run(...identity,Number(full));
          entry.full.set(key,Number(full));
          if (full && (prior === null ? c.fireAlreadyFull !== false : prior === 0)) enqueueAuto(owner,macro,bot,{});
        } else if (type === 'Timer') {
          const timer = timers.get(key);
          const delay = (c.seconds + Math.random() * (c.jitter || 0)) * 1000;
          if (timer?.session !== entry.session || timer.version !== version) timers.set(key,{session:entry.session,version,at:now+delay});
          else if (now >= timer.at) { timer.at = now+delay; enqueueAuto(owner,macro,bot,{}); }
        } else if (type === 'Schedule') {
          const parts = new Intl.DateTimeFormat('en-CA',{timeZone:c.zone,year:'numeric',month:'2-digit',day:'2-digit',
            hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(now);
          const date = Object.fromEntries(parts.map(({type,value})=>[type,value]));
          if (date.hour+':'+date.minute === c.time &&
              claimSlot.run(owner,macro.id,bot.name,[date.year,date.month,date.day,c.zone,c.time].join(':')).changes) enqueueAuto(owner,macro,bot,{});
        }
      }
      pump(bot);
    }
  }
  function complete(job,state,message) {
    if (message) job.log.push(message);
    updateRun.run(state,Date.now(),JSON.stringify(job.log),job.id);
  }
  function enqueue(owner,macro,bot,mode,payload = {}) {
    const queue = queues.get(bot) || [];
    if ((mode !== 'Auto' && (!ready(bot) || bot.session.manual)) || !bot.session || queue.length >= 10 ||
      (mode === 'Auto' && queue.some(job => job.owner === owner && job.macro.id === macro.id && job.mode === mode))) return false;
    const id = Number(insertRun.run(owner,macro.id,bot.name,mode,Date.now()).lastInsertRowid);
    queue.push({id,owner,macro,bot,session:bot.session,mode,payload,log:[], at:Date.now(), controller:new AbortController()});
    queues.set(bot,queue);
    pump(bot);
    return id;
  }
  function pump(bot) {
    const entry = attached.get(bot);
    if (running.has(bot) || !ready(bot) || bot.session.manual || entry?.session !== bot.session || entry.dead) return;
    const queue = queues.get(bot);
    while (queue?.length) {
      const job = queue.shift();
      const current = find.get(job.owner,job.macro.id);
      if (job.payload.window && job.payload.window !== job.session.bot.currentWindow) {
        complete(job,'Interrupted','Menu pemicu sudah tertutup atau diganti.');
        continue;
      }
      if (!current || !online(bot,job.session) || !assigned(job.owner,JSON.parse(current.body),bot) ||
          Date.now()-job.at > 120000 || (job.mode === 'Auto' && !JSON.parse(current.body).auto)) {
        complete(job,'Interrupted','Antrian kedaluwarsa atau akses berubah.');
        continue;
      }
      running.set(bot,job);
      void execute(job).finally(() => { running.delete(bot); if (closing && !running.size) db.close(); else if (!closing) pump(bot); })
        .catch(error => console.error('[macros]',error.message));
      break;
    }
    if (!queue?.length) queues.delete(bot);
  }
  async function execute(job) {
    const {bot,session,macro,controller} = job;
    const timeout = setTimeout(() => controller.abort('Batas waktu run tercapai.'),1800000);
    const vars = new Map();
    let dispatched = 0;
    let gui, mining;
    const condition = config => evaluate(config,session.bot,vars);
    function stepLog(message) {
      job.log.push(message);
      if (job.log.length > 250) job.log.shift();
      updateRun.run('Running',null,JSON.stringify(job.log),job.id);
    }
    function check() {
      controller.signal.throwIfAborted();
      if (!online(bot,session) || session.manual || !access(job.owner,bot)) throw Error('Bot offline atau akses berubah.');
    }
    async function run(list) {
      for (const node of list) {
        check();
        if (node.cut) return false;
        if (++dispatched > 1000) throw Error('Batas 1000 langkah per run terlampaui.');
        stepLog(node.type);
        const c = node.config;
        if (node.type === 'Wait') await sleep(c.seconds*1000,null,{signal:controller.signal});
        if (node.type === 'Hold item') await mining.equip({...c,item:interpolate(c.item,vars)});
        if (node.type === 'Hold left click') mining.start({...c,target:interpolate(c.target,vars)});
        if (node.type === 'Release left click') await mining.release();
        if (node.type === 'Wait for') await gui.waitFor(c);
        if (node.type === 'Use GUI') await gui.use(c);
        if (node.type === 'Close GUI') await gui.close(c);
        if (node.type === 'Chat') {
          const text = interpolate(c.text,vars);
          if (text.length > 250 || /[\r\n]/.test(text)) throw Error('Hasil Chat tidak valid.');
          for (let delay = bot.chatCooldownRemaining(); delay > 0; delay = bot.chatCooldownRemaining()) {
            await sleep(delay,null,{signal:controller.signal});
            check();
          }
          const sent = bot.sendChat(text);
          if (!sent.ok) throw Error(sent.error);
        }
        if (node.type === 'Set variable') {
          const raw = c.source === 'Manual' && typeof c.value === 'string' ? interpolate(c.value,vars) :
            c.source === 'Manual' ? c.value : job.payload.text;
          const value = c.valueType === 'Number' ? Number(raw) : c.valueType === 'Boolean' ? String(raw).toLowerCase() === 'true' : String(raw);
          if (raw == null || (c.valueType === 'Number' && !Number.isFinite(value)) ||
              (c.valueType === 'Boolean' && !/^(true|false)$/i.test(raw))) throw Error('Nilai variabel tidak valid.');
          vars.set(c.name,value);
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
          try {
            for (const [index,value] of entries.entries()) {
              check();
              vars.set(c.binding,value);
              stepLog('For each · '+(index+1)+' / '+entries.length+' · '+c.binding);
              if (!await run(node.body)) return false;
            }
          } finally {
            if (hasOuter) vars.set(c.binding,outerValue);
            else vars.delete(c.binding);
          }
        }
        if (node.type === 'One at a time') {
          if (mining?.isHeld()) throw Error('Lepaskan klik kiri sebelum menunggu giliran.');
          const task = c.task.trim();
          const key = JSON.stringify([job.owner,bot.server?.host?.toLowerCase(),bot.server?.port,task]);
          stepLog('Menunggu giliran · '+task);
          const releaseTask = await acquireTask(key,c.timeout,controller.signal);
          try {
            check();
            stepLog('Giliran mulai · '+task);
            if (!await run(node.body)) return false;
          } finally {
            try { await mining?.release(false); }
            finally { releaseTask(); }
            stepLog('Giliran selesai · '+task);
          }
        }
      }
      return true;
    }
    try {
      updateRun.run('Running',null,'[]',job.id);
      checkStateStops(job);
      function hasSteps(list, types) {
        return list.some(step => types.includes(step.type) ||
          (step.yes && (hasSteps(step.yes,types) || hasSteps(step.no,types))) ||
          (step.body && hasSteps(step.body,types)));
      }
      if (hasSteps(macro.steps,['Wait for','Use GUI','Close GUI'])) {
        gui = createGuiRun(session.bot,controller.signal,check,stepLog,job.payload.window);
      }
      if (macro.stops.some(stop => stop.type === 'Tool durability') ||
          hasSteps(macro.steps,['Hold item','Hold left click','Release left click'])) {
        mining = createMiningRun(session.bot,controller,check,stepLog,macro.stops);
        mining.checkDurability();
      }
      const connected = await run(macro.steps);
      check();
      await mining?.release(false);
      check();
      complete(job,'Completed',connected ? null : 'Jalur terputus.');
    } catch (error) {
      complete(job,controller.signal.aborted ? 'Stopped' : 'Failed',
        controller.signal.aborted ? String(controller.signal.reason) : String(error.message));
    } finally {
      gui?.dispose();
      await mining?.dispose();
      clearTimeout(timeout);
    }
  }
  function stop(owner,id,botName,mode) {
    for (const job of running.values()) {
      if (job.owner === owner && job.macro.id === id && (!botName || job.bot.name === botName) && (!mode || job.mode === mode)) job.controller.abort('Dihentikan dari dashboard.');
    }
    for (const [bot, queue] of queues) {
      const keep = queue.filter(job => {
        if (job.owner !== owner || job.macro.id !== id || (botName && job.bot.name !== botName) || (mode && job.mode !== mode)) return true;
        complete(job,'Stopped','Dikeluarkan dari antrian.');
        return false;
      });
      if (keep.length) queues.set(bot,keep); else queues.delete(bot);
    }
  }
  function runTick() {
    try { tick(); } catch (error) { console.error('[macros]',error.message); }
  }
  runTick();
  const timer = setInterval(runTick,interval).unref();
  return {
    list(owner) {
      return {
        macros:definitions.filter(row => row.owner === owner).map(row => ({...row.macro,version:row.version})),
        runs:db.prepare('SELECT * FROM macro_runs WHERE owner=? ORDER BY id DESC LIMIT 100').all(owner)
          .filter(row => manager.list.some(bot => bot.name === row.bot && access(owner,bot)))
          .map(row => ({...row,log:JSON.parse(row.log)})),
      };
    },
    mutate(owner, body) {
      if (!body || typeof body.id !== 'string' || !idPattern.test(body.id)) throw Error('ID macro tidak valid.');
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
        write.run(owner,body.id,version,JSON.stringify(macro));
        reload();
        if (!macro.auto) stop(owner,body.id,null,'Auto');
        return {macro:{...macro,version}};
      }
      if (!current) throw Error('Macro tidak ditemukan.');
      const macro = JSON.parse(current.body);
      if (body.action === 'delete') {
        stop(owner,body.id);
        db.prepare('DELETE FROM macros WHERE owner=? AND id=?').run(owner,body.id);
        db.prepare('DELETE FROM macro_trigger_state WHERE owner=? AND macro=?').run(owner,body.id);
        reload();
        return {ok:true};
      }
      if (body.action === 'stop') { stop(owner,body.id,body.bot); return {ok:true}; }
      if (body.action === 'dry') {
        const candidate = body.macro;
        validate(candidate);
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
      const available = targets(owner,macro).filter(bot => !body.bot || bot.name === body.bot);
      if (!available.length || (body.action === 'test' && (!body.bot || available.length !== 1))) throw Error('Pilih bot yang dapat diakses.');
      const runs = available.map(bot => enqueue(owner,macro,bot,body.action === 'test' ? 'Test' : 'Manual')).filter(Boolean);
      if (!runs.length) throw Error('Bot offline atau antrian penuh.');
      return {runs};
    },
    close() {
      closing = true;
      clearInterval(timer);
      for (const entry of attached.values()) entry.remove();
      for (const job of running.values()) job.controller.abort('Worker berhenti.');
      // Database remains available for active jobs to finalize their status.
      if (!running.size) db.close();
    },
  };
}

module.exports = {createMacros};
