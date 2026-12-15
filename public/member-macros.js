(() => {
  'use strict';

  const panel = document.getElementById('macroPanel');
  const filters = ['All', 'Running', 'Stopped', 'Auto off'];
  const groups = {
    "trigger": {
      "Join": "Connection",
      "World change": "Connection",
      "Teleported": "Connection",
      "Timer": "Time",
      "Schedule": "Time",
      "Night / day": "Time",
      "Death": "The bot",
      "Damaged": "The bot",
      "Bot stops moving": "The bot",
      "Tool durability": "The bot",
      "Chat message": "Chat and screens",
      "Player joins": "Chat and screens",
      "Window opens": "Chat and screens",
      "Sign opens": "Chat and screens",
      "Dialog opens": "Chat and screens",
      "Player appears": "Nearby",
      "Player leaves": "Nearby",
      "Mob appears": "Nearby",
      "Mob leaves": "Nearby",
      "Block in range": "Nearby",
      "Block broken": "Nearby",
      "Inventory full": "Inventory",
      "Item appears": "Inventory",
      "Item disappears": "Inventory"
    },
    "step": {
      "Start fishing": "Automation",
      "Stop fishing": "Automation",
      "Start auto hit": "Automation",
      "Stop auto hit": "Automation",
      "Record income": "Automation",
      "Chat": "Communication",
      "Write on sign": "Communication",
      "Left click once": "Clicking",
      "Hold left click": "Clicking",
      "Release left click": "Clicking",
      "Right click once": "Clicking",
      "Place block": "Clicking",
      "Hold right click": "Clicking",
      "Release right click": "Clicking",
      "Use GUI": "Inventory",
      "Use inventory": "Inventory",
      "Close GUI": "Inventory",
      "Hold item": "Inventory",
      "Swap hands": "Inventory",
      "Drop": "Inventory",
      "Drop all": "Inventory",
      "Move": "Movement and bot actions",
      "Walk to": "Movement and bot actions",
      "Look": "Movement and bot actions",
      "Look at entity": "Movement and bot actions",
      "Look at block": "Movement and bot actions",
      "Look at variable": "Movement and bot actions",
      "Sneak once": "Movement and bot actions",
      "Hold sneak": "Movement and bot actions",
      "Release sneak": "Movement and bot actions",
      "Jump once": "Movement and bot actions",
      "Hold jump": "Movement and bot actions",
      "Release jump": "Movement and bot actions",
      "Enable auto eat": "Movement and bot actions",
      "Disable auto eat": "Movement and bot actions",
      "Wait": "Timing",
      "Wait for": "Timing",
      "If": "Logic",
      "Repeat": "Logic",
      "For each": "Logic",
      "One at a time": "Logic",
      "Set variable": "Logic"
    },
    "stop": {
      "Player appears": "Nearby",
      "Player leaves": "Nearby",
      "Player joins": "Nearby",
      "Mob appears": "Nearby",
      "Mob leaves": "Nearby",
      "Block in range": "Nearby",
      "Block broken": "Nearby",
      "Death": "The bot",
      "Damaged": "The bot",
      "Bot stops moving": "The bot",
      "Tool durability": "The bot",
      "Inventory full": "Inventory",
      "Item appears": "Inventory",
      "Item disappears": "Inventory",
      "Chat message": "Chat and screens",
      "Window opens": "Chat and screens",
      "Sign opens": "Chat and screens",
      "Dialog opens": "Chat and screens",
      "World change": "World",
      "Teleported": "World",
      "Night / day": "World"
    },
    "if": {
      "Has an item": "Inventory",
      "Item is gone": "Inventory",
      "Inventory full": "Inventory",
      "Slot holds item": "Inventory",
      "Slot is empty": "Inventory",
      "Tool is worn": "Inventory",
      "Window is open": "Screens",
      "Sign is open": "Screens",
      "Dialog is open": "Screens",
      "Window slot holds item": "Screens",
      "Window slot is empty": "Screens",
      "Entity in view": "Entities",
      "Entity is gone": "Entities",
      "Player is online": "Entities",
      "Health is low": "The bot",
      "Near a spot": "The bot",
      "Bot is still": "The bot",
      "Block in range": "The bot",
      "In a world": "World",
      "Time of day": "World",
      "A variable": "Variables"
    }
  };
  const catalog = Object.fromEntries(Object.entries(groups).map(([role, group]) => [role, Object.keys(group)]));
  const fields = {
    Timer: [['seconds', 'Interval (detik)', 'number', 300], ['jitter', 'Jitter (detik)', 'number', 0, true]],
    Schedule: [['time', 'Jam lokal', 'time', '09:00'], ['zone', 'Zona waktu IANA', 'text', 'Asia/Jakarta']],
    Damaged: [['damage', 'HP hilang minimal', 'number', 1]],
    'Chat message': [['contains', 'Pesan mengandung', 'text', ''], ['sender', 'Nama pengirim lengkap (opsional)', 'text', '', true]],
    'Player joins': [['player', 'Nama pemain', 'text', '', true]],
    Chat: [['text', 'Pesan atau perintah', 'text', '']],
    Wait: [['seconds', 'Durasi (detik)', 'number', 2]],
    'Set variable': [['name', 'Nama variabel', 'text', ''], ['source', 'Sumber', ['Manual', 'Trigger chat'], 'Manual']],
  };
  const num = (key, label, value) => [key, label, 'number', value];
  const text = (key, label, value = '', optional = true) => [key, label, 'text', value, optional];
  const choice = (key, label, ...values) => [key, label, values, values[0]];
  const item = text('item', 'Item ID', '', false);
  const radius = num('radius', 'Radius (blok)', 16);
  const slot = num('slot', 'Indeks slot', 0);
  const seconds = num('seconds', 'Durasi (detik)', 2);
  const timeout = num('timeout', 'Timeout (detik)', 10);
  const amount = num('amount', 'Jumlah', 1);
  const hand = choice('hand', 'Tangan', 'Main hand', 'Off hand');
  const pos = ['x', 'y', 'z'].map(axis => num(axis, axis.toUpperCase(), 0));
  const world = text('world', 'Dimension ID');
  const windowFields = [text('windowType', 'Jenis window'), text('title', 'Judul window')];
  const signFields = [...pos, choice('side', 'Sisi', 'Front', 'Back')];
  const dialogFields = [text('dialogKind', 'Jenis dialog (contoh minecraft:notice)'), text('dialogId', 'ID dialog dari registry'), text('title', 'Judul dialog')];
  const capacity = choice('capacity', 'Kapasitas', 'No empty slot', 'No room for item');
  const target = text('target', 'Target');
  const checkField = ['check', 'Kondisi', catalog.if, 'Health is low'];
  const repeatChecks = ['Health is low', 'A variable', 'Inventory full', 'Has an item', 'Item is gone',
    'Slot holds item', 'Slot is empty', 'Tool is worn', 'Window is open', 'Window slot holds item', 'Window slot is empty',
    'Player is online', 'Near a spot', 'In a world', 'Time of day', 'Block in range', 'Entity in view', 'Entity is gone', 'Bot is still', 'Sign is open', 'Dialog is open'];

  Object.assign(fields, {
    'World change': [text('from', 'Dimensi asal'), text('to', 'Dimensi tujuan')],
    Teleported: [num('distance', 'Perpindahan minimum dari server (blok)', 8), world],
    'Night / day': [choice('period', 'Peralihan', 'Day', 'Night')],
    'Bot stops moving': [num('epsilon', 'Toleransi gerak (0–4 blok)', 0.05), num('seconds', 'Lama diam (1–30 detik)', 2)],
    'Tool durability': [hand, text('item', 'Item ID'), num('remaining', 'Durability tersisa', 10)],
    'Window opens': windowFields,
    'Sign opens': signFields,
    'Dialog opens': dialogFields,
    'Player appears': [text('player', 'Nama pemain'), radius],
    'Player leaves': [text('player', 'Nama pemain yang keluar dari radius'), radius],
    'Mob appears': [text('entity', 'Entity ID'), radius],
    'Mob leaves': [text('entity', 'Entity ID yang keluar dari radius'), radius],
    'Block in range': [text('block', 'Block ID', '', false), radius],
    'Block broken': [text('block', 'Block ID sebelum berubah menjadi udara'), radius],
    'Inventory full': [capacity],
    'Item appears': [item, amount],
    'Item disappears': [item, amount],
    'Write on sign': [...signFields, ...[1, 2, 3, 4].map(n => text('line' + n, 'Baris ' + n))],
    'Left click once': [text('target', 'Koordinat blok X Y Z (kosong: arah pandang)'), num('reach', 'Jangkauan (1–5 blok)', 4)],
    'Hold left click': [text('target', 'Target X Y Z atau {{variabel}} (kosong: arah pandang)'), num('maxHold', 'Maksimum tahan (detik)', 300)],
    'Right click once': [text('target', 'Koordinat blok X Y Z (kosong: pakai item)'), hand],
    'Place block': [...pos, world, text('item','ID blok di tangan utama', '', false), num('timeout','Tunggu konfirmasi (1–30 detik)',5)],
    'Hold right click': [hand, num('maxHold', 'Maksimum tahan (1–60 detik)', 60)],
    'Use GUI': [...windowFields, slot, item, choice('click', 'Klik', 'Left click', 'Right click', 'Shift click'), text('result', 'Konfirmasi chat server (kosong: window ditutup)'), timeout],
    'Use inventory': [num('slot', 'Slot sumber di tas atau hotbar', 9), item, choice('click', 'Pindahkan (Left: semua, Right: satu, Shift: otomatis)', 'Left click', 'Right click', 'Shift click')],
    'Close GUI': windowFields,
    'Hold item': [item, hand],
    'Swap hands': [text('item', 'Item yang diharapkan di tangan utama')],
    Drop: [item, num('amount', 'Jumlah yang dibuang (1–64)', 1)],
    'Drop all': [choice('dropMode', 'Tas dan hotbar. Armor dan off hand dikecualikan.', 'Matching item', 'All inventory'), item],
    Move: [choice('direction', 'Arah', 'Forward', 'Back', 'Left', 'Right'), choice('mode', 'Mode (Sprint hanya Forward)', 'Walk', 'Sprint'), num('seconds', 'Durasi (1–30 detik)', 2)],
    'Walk to': [...pos, world, num('tolerance', 'Toleransi (0,2–8 blok)', 1), num('timeout', 'Timeout jalur langsung (1–120 detik)', 10)],
    Look: [num('yaw', 'Yaw Minecraft (0° ke selatan)', 0), num('pitch', 'Pitch Minecraft (positif ke bawah)', 0)],
    'Look at entity': [text('entity', 'Entity ID atau nama', '', false), radius],
    'Look at block': [...pos, world],
    'Look at variable': [text('variable', 'Variabel koordinat X Y Z', '', false)],
    'Sneak once': [num('seconds', 'Durasi (detik)', 1)],
    'Hold sneak': [num('maxHold', 'Maksimum tahan (1–30 detik)', 30)],
    'Jump once': [num('timeout', 'Timeout menunggu lompatan (1–30 detik)', 10)],
    'Hold jump': [num('maxHold', 'Maksimum tahan (1–30 detik)', 30)],
    'Start auto hit': [choice('target','Mob di arah pandang',...(window.BotModules?.mobs || ['zombie'])),num('reach','Jarak 1–3 blok',3),num('interval','Jeda 500–60000 ms',1000)],
    'Record income': [text('variable','Harga GUI · klik slot yang sama dan konfirmasi lewat chat server','harga',false)],
    'Enable auto eat': [num('food', 'Ambang lapar (1–19 food points)', 14), text('foodItem', 'Item makanan (kosong: pilih otomatis)')],
    'Wait for': [choice('check', 'Kondisi', 'Window opens', 'Window is open'), timeout, choice('onTimeout', 'Saat timeout', 'Fail', 'Continue')],
    If: [checkField],
    Repeat: [choice('repeatMode', 'Mode', 'Fixed count', 'While', 'Until'), num('limit', 'Batas iterasi', 100)],
    'For each': [choice('collection', 'Sumber', 'Input lines', 'Inventory items', 'Nearby players', 'Nearby entities', 'Blocks in range'), text('binding', 'Nama variabel iterasi', 'entry', false), num('limit', 'Batas hasil', 100)],
    'One at a time': [text('task', 'Kunci tugas bersama pada server ini', '', false), timeout],
    'Set variable': [text('name', 'Nama variabel', '', false), choice('source', 'Sumber', 'Manual', 'Trigger chat', 'GUI price', 'Calculation'), choice('valueType', 'Tipe nilai', 'Text', 'Number', 'Boolean')],
  });
  const checkFields = {
    'Has an item': [item, num('minimum', 'Jumlah minimum', 1)],
    'Item is gone': [item],
    'Inventory full': [capacity],
    'Slot holds item': [slot, item, amount],
    'Slot is empty': [slot],
    'Tool is worn': fields['Tool durability'],
    'Window is open': windowFields,
    'Sign is open': signFields,
    'Dialog is open': dialogFields,
    'Window slot holds item': [...windowFields, slot, item, amount],
    'Window slot is empty': [...windowFields, slot],
    'Entity in view': [text('entity', 'Entity ID atau nama', '', false), radius, choice('sight', 'Garis pandang (Visible: tanpa penghalang)', 'Visible', 'Tracked')],
    'Entity is gone': [text('entity', 'Entity ID atau nama', '', false), radius],
    'Player is online': [text('player', 'Nama pemain', '', false)],
    'Health is low': [num('hp', 'HP maksimum', 8)],
    'Near a spot': [...pos, world, radius],
    'Bot is still': fields['Bot stops moving'],
    'Block in range': fields['Block in range'],
    'In a world': [text('world', 'Dimension ID', '', false)],
    'Time of day': [num('fromTick', 'Tick awal', 0), num('toTick', 'Tick akhir', 12000)],
    'A variable': [text('variable', 'Nama variabel', '', false), choice('operator', 'Operator', '=', '≠', '>', '≥', '<', '≤'), text('operand', 'Nilai pembanding', '', false)],
  };
  const blocks = ['Repeat', 'For each', 'One at a time'];

  let bots = [], macros = [], accountKey, draft, selection, history, redo, baseline;
  let query = '', filter = 'All', zoom = 1, view = 'list', flash = '';

  const node = (tag, className, text) => {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  };
  const button = (text, action, className) => {
    const el = node('button', className, text);
    el.type = 'button';
    if (action) el.addEventListener('click', action);
    return el;
  };
  function disabled(text) {
    const el = button(text);
    el.disabled = true;
    el.title = 'Tersedia setelah runner tersambung';
    return el;
  }
  function select(values, current, change, categories) {
    const el = node('select');
    const optionGroups = new Map();
    for (const value of values) {
      const option = node('option', '', value);
      option.value = value;
      const category = categories?.[value];
      if (!category) el.append(option);
      else {
        if (!optionGroups.has(category)) {
          const group = node('optgroup');
          group.label = category;
          optionGroups.set(category, group);
          el.append(group);
        }
        optionGroups.get(category).append(option);
      }
    }
    el.value = current;
    el.addEventListener('change', () => change(el.value));
    return el;
  }
  function input(type, value, change) {
    const el = node(type === 'textarea' ? 'textarea' : 'input');
    if (type !== 'textarea') el.type = type;
    if (type === 'number') el.step = 'any';
    if (type === 'textarea') el.rows = 4;
    el.value = value ?? '';
    el.addEventListener('change', () => change(el.value));
    return el;
  }
  function label(text, control) {
    const el = node('label', 'macro-field');
    el.append(node('span', '', text), control);
    return el;
  }
  function options(entry) {
    const {type, config} = entry;
    const available = [...(fields[type] || [])];
    if (type === 'Wait for') available.push(...windowFields);
    if (type === 'Use inventory' && config.click !== 'Shift click') available.push(num('destination','Slot tujuan kosong',10));
    if (type === 'Repeat') available.push(config.repeatMode === 'Fixed count' ? num('count', 'Jumlah pengulangan', 3) : ['check', 'Kondisi', repeatChecks, 'Health is low']);
    if (type === 'For each') {
      if (config.collection === 'Input lines') available.push(['lines', 'Satu nilai per baris', 'textarea', '', false]);
      else available.push(text('filter', 'Filter'), ...(config.collection === 'Inventory items' ? [] : [radius]));
    }
    if (type === 'Set variable') {
      const sources = {
        Manual: [text('value', 'Nilai', '', false)],
        'GUI price': [...windowFields, slot, item, choice('locale', 'Format harga di lore', 'id-ID', 'en-US')],
        Calculation: [text('expression', 'Rumus, misalnya ({{harga}} + 10) * 2', '', false)],
      };
      available.push(...(sources[config.source] || []));
      if (['Calculation','GUI price'].includes(config.source)) {
        const valueType=available.findIndex(([key])=>key==='valueType');
        available[valueType]=choice('valueType','Tipe nilai','Number','Text');
      }
    }
    if (available.some(([key]) => key === 'check') && type !== 'Wait for') available.push(...(checkFields[config.check || checkField[3]] || []));
    if (available.includes(capacity) && config.capacity === 'No room for item') available.push(item);
    if ((type==='Set variable' && config.source==='GUI price') ||
        ['Use GUI','Use inventory','Hold item','Swap hands','Tool durability','Item appears','Item disappears'].includes(type) ||
        (['If','Repeat'].includes(type) && ['Has an item','Item is gone','Slot holds item','Tool is worn','Window slot holds item'].includes(config.check))) {
      available.push(text('customName','Nama custom persis (tanpa warna)'), text('modelData','CustomModelData (angka)'));
    }
    return available.filter(([key]) => key !== 'item' || config.dropMode !== 'All inventory');
  }
  function populate(entry) {
    for (const [key,,,initial] of options(entry)) entry.config[key] ??= initial;
    for (const [key,,,initial] of options(entry)) entry.config[key] ??= initial;
    return entry;
  }
  function make(type) {
    const entry = { id: crypto.randomUUID(), type, config: {} };
    if (type === 'If') Object.assign(entry, { yes: [], no: [] });
    if (blocks.includes(type)) entry.body = [];
    return populate(entry);
  }

  function count(steps) {
    return steps.reduce((total, step) => total + 1 + (step.yes ? count(step.yes) + count(step.no) : count(step.body || [])), 0);
  }
  function read(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; }
    catch { return fallback; }
  }
  function write(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; }
    catch { return false; }
  }
  function autosaveDraft() {
    if (draft) write(accountKey + ':draft', { draft, baseline });
  }
  function dirty() { return draft && JSON.stringify(draft) !== baseline; }
  function notify(text) {
    flash = text;
    panel.querySelector('[role="status"]').textContent = text;
  }
  function newMacro() {
    const target=bots.find(b=>b.name===queryParams.get('bot')) || bots[0];
    open({ id: crypto.randomUUID(), name: 'Untitled macro', auto: !!window.BotMCMacroDemo, assignment: { mode: 'explicit', bots: target?[target.name]:[] },
      trigger: make('Join'), stops: [], steps: [] }, '');
    autosaveDraft();
    panel.querySelector('#macroName').select();
  }
  function open(value, saved = JSON.stringify(value)) {
    draft = structuredClone(value);
    baseline = saved;
    selection = null;
    history = [];
    redo = [];
    camera = null;
    zoom = 1;
    view = 'editor';
    flash = '';
    render();
  }
  function updateDraft(change, redraw = true) {
    history.push(structuredClone(draft));
    if (history.length > 100) history.shift();
    redo = [];
    change();
    autosaveDraft();
    if (redraw) redrawEditor();
    else {
      const undo = panel.querySelector('[data-macro-history="undo"]');
      const forward = panel.querySelector('[data-macro-history="redo"]');
      if (undo) undo.disabled = false;
      if (forward) forward.disabled = true;
    }
  }
  let camera;
  let panMode = false;
  function redrawEditor(focusId) {
    render();
    if (focusId) document.getElementById(focusId)?.focus({ preventScroll: true });
  }

  function locateStep(list, id, depth = 0) {
    for (const item of list) {
      if (item.id === id) return {list, item, depth};
      for (const children of [item.yes, item.no, item.body]) {
        if (!children) continue;
        const match = locateStep(children, id, depth + 1);
        if (match) return match;
      }
    }
  }

  function nesting(item) {
    if (!item.yes && !item.body) return 0;
    const children = item.body || [...item.yes, ...item.no];
    return 1 + Math.max(0, ...children.map(nesting));
  }

  function rewire(output, input) {
    const sourceId = output.dataset.source;
    const targetId = input.dataset.id;
    const branch = output.dataset.branch;
    const source = sourceId === draft.trigger.id
      ? {item: draft.trigger, list: draft.steps, depth: 0}
      : locateStep(draft.steps, sourceId);
    const target = locateStep(draft.steps, targetId);
    if (!source || !target || sourceId === targetId) return notify('Pilih dua node yang berbeda.');
    if (locateStep([target.item], sourceId)) return notify('Sambungan ini akan membuat siklus.');
    if (source.depth + (branch ? 1 : 0) + nesting(target.item) > 8) return notify('Batas kedalaman cabang adalah 8.');
    const destination = branch ? source.item[branch] : source.list;
    const first = branch || source.item === draft.trigger;
    const next = destination[first ? 0 : destination.indexOf(source.item) + 1];
    if (next === target.item && !target.item.cut) return notify('Kedua node sudah terhubung.');
    updateDraft(() => {
      const oldIndex = target.list.indexOf(target.item);
      target.list.splice(oldIndex, 1);
      const index = first ? 0 : destination.indexOf(source.item) + 1;
      destination.splice(index, 0, target.item);
      delete target.item.cut;
      // Inserting across a severed edge bridges the gap with the new step.
      if (next?.cut) delete next.cut;
      if (source.list === target.list && oldIndex === 0 && source.list[0] === source.item) delete source.item.cut;
      selection = null;
    });
    notify('Terhubung · ' + source.item.type + (branch ? ' (' + branch + ')' : '') + ' → ' + target.item.type);
  }

  function outputPort(item, branch) {
    const port = node('span','wire-port wire-out');
    port.dataset.source = item.id;
    if (branch) port.dataset.branch = branch;
    port.title = 'Tarik ke step tujuan' + (branch ? ' · ' + branch : '');
    return port;
  }

  function enableWiring(viewport, canvas, wires) {
    let wire;
    function endpoint(event) {
      const el = document.elementFromPoint(event.clientX,event.clientY);
      if (!el || !canvas.contains(el)) return null;
      if (wire.reverse) return el.closest('.wire-out') || el.closest('.macro-node')?.querySelector('.wire-out');
      return el.closest('.macro-node[data-role="step"]');
    }
    function preview(event) {
      if (!wire || wire.id !== event.pointerId) return;
      const target = endpoint(event);
      wire.hover?.classList.remove('wire-hover');
      wire.hover = target;
      target?.classList.add('wire-hover');
      const root = canvas.getBoundingClientRect();
      const origin = wire.port.getBoundingClientRect();
      const x = (origin.left + origin.width/2 - root.left)/zoom;
      const y = (origin.top + origin.height/2 - root.top)/zoom;
      const tx = (event.clientX - root.left)/zoom;
      const ty = (event.clientY - root.top)/zoom;
      const bend = Math.max(40,Math.abs(tx-x)/2) * (wire.reverse ? -1 : 1);
      wire.path.setAttribute('d',['M',x,y,'C',x+bend,y,tx-bend,ty,tx,ty].join(' '));
    }
    function end(event) {
      if (!wire || wire.id !== event.pointerId) return;
      const target = event.type === 'pointerup' ? endpoint(event) : null;
      const {port,reverse,path,hover} = wire;
      wire = null;
      path.remove();
      hover?.classList.remove('wire-hover');
      viewport.classList.remove('wiring');
      if (target) {
        if (reverse) rewire(target,port.closest('.macro-node'));
        else rewire(port,target);
      }
    }
    viewport.addEventListener('pointerdown', event => {
      const port = event.target.closest('.wire-port');
      if (!port && !wire) return;
      event.stopImmediatePropagation();
      if (!port || wire || event.button !== 0) return;
      event.preventDefault();
      const path = document.createElementNS(wires.namespaceURI,'path');
      path.classList.add('pending-wire');
      wires.append(path);
      wire = {port, path, id:event.pointerId, reverse:port.classList.contains('wire-in')};
      viewport.classList.add('wiring');
      viewport.setPointerCapture(event.pointerId);
      preview(event);
    }, true);
    viewport.addEventListener('pointermove', preview);
    for (const type of ['pointerup','pointercancel','lostpointercapture']) viewport.addEventListener(type,end);
    viewport.addEventListener('click',event => {
      if (event.target.closest('.wire-port')) event.stopPropagation();
    },true);
  }

  function bindCanvas(viewport, canvas, tools) {
    const svgNS = 'http://www.w3.org/2000/svg';
    const wires = document.createElementNS(svgNS, 'svg');
    wires.classList.add('macro-wires');
    wires.setAttribute('aria-hidden', 'true');
    canvas.prepend(wires);
    enableWiring(viewport, canvas, wires);
    const edges = [];
    const frame = canvas.querySelector('.macro-boundary');
    const incoming = new Map();
    function connect(a, b) {
      if (b?.matches('.macro-add')) {
        incoming.set(b, a);
        return;
      }
      const plus = a?.matches('.macro-add') ? a : null;
      if (plus) a = incoming.get(plus);
      if (!a || (!b && !plus)) return;
      if (b?.dataset.cut) {
        if (plus) plus.style.visibility = 'hidden';
        return;
      }
      const path = document.createElementNS(svgNS, 'path');
      if(b?.dataset.id) path.dataset.edge=b.dataset.id;
      wires.append(path);
      edges.push({ a, b, path, plus });
    }
    function trace(line, previous, end) {
      for (const child of line.children) {
        if (child.matches('.macro-branches')) {
          for (const lane of child.children) {
            connect(previous, lane.firstElementChild);
            trace(lane.lastElementChild, lane.firstElementChild, child.nextElementSibling);
          }
          previous = null;
        } else if (child.matches('.macro-loop')) {
          trace(child.lastElementChild, previous, child.nextElementSibling);
          previous = null;
        } else {
          connect(previous, child);
          previous = child;
        }
      }
      connect(previous, end);
    }
    trace(canvas.querySelector('.macro-flow'));
    const cards = [...canvas.querySelectorAll('.macro-node')];
    function place(card, point) {
      card.style.transform = 'translate(' + point.x + 'px,' + point.y + 'px)';
    }
    for (const card of cards) {
      const point = draft.positions?.[card.dataset.id];
      if (point) place(card, point);
    }
    const anchors = new Map();
    const shapes = [...canvas.querySelectorAll('.macro-flow :is(.macro-node,.macro-join,.macro-chip,.macro-loop)')];
    function draw() {
      const root = canvas.getBoundingClientRect();
      const rects = new Map();
      function bounds(el) {
        if (!rects.has(el)) rects.set(el, el.getBoundingClientRect());
        return rects.get(el);
      }
      const boxes = shapes.map(bounds);
      const minX = (Math.min(...boxes.map(box => box.left)) - root.left) / zoom;
      let maxX = (Math.max(...boxes.map(box => box.right)) - root.left) / zoom;
      const minY = (Math.min(...boxes.map(box => box.top)) - root.top) / zoom;
      const maxY = (Math.max(...boxes.map(box => box.bottom)) - root.top) / zoom;
      for (const {plus} of edges) {
        if (!plus || anchors.has(plus)) continue;
        const box = bounds(plus);
        anchors.set(plus, {x: (box.left + box.width/2 - root.left)/zoom, y: (box.top + box.height/2 - root.top)/zoom});
      }
      for (const {a, b, path, plus} of edges) {
        const left = bounds(a), right = b && bounds(b);
        const x = (left.right - root.left) / zoom;
        const y = (left.top + left.height / 2 - root.top) / zoom;
        const tx = right ? (right.left - root.left) / zoom : x + 42;
        const ty = right ? (right.top + right.height / 2 - root.top) / zoom : y;
        if (plus) {
          // Symmetric handles place the cubic midpoint halfway between its endpoints.
          const midX = right ? (x + tx)/2 : tx;
          const midY = (y + ty)/2;
          const origin = anchors.get(plus);
          place(plus, {x: midX - origin.x, y: midY - origin.y});
          maxX = Math.max(maxX, midX + 16);
        }
        const bend = Math.max(12, Math.abs(tx - x) * .48, Math.min(85, Math.abs(ty-y) * .5));
        path.setAttribute('d', ['M', x,y,'C',x+bend,y,tx-bend,ty,tx,ty].join(' '));
      }
      frame.style.left = minX - 30 + 'px';
      frame.style.width = Math.max(370, maxX - minX + 60) + 'px';
      const padding = 52 + frame.firstElementChild.offsetHeight / 2;
      frame.style.top = minY - padding + 'px';
      frame.style.height = maxY - minY + padding + 66 + 'px';
    }
    const map=node('canvas','flow-map');
    map.width=316;
    map.height=168;
    if(count(draft.steps)>=4) viewport.append(map);
    function paintMap(){
      if(!map.isConnected) return;
      const ctx=map.getContext('2d');
      ctx.clearRect(0,0,map.width,map.height);
      const scale=Math.min(296/frame.offsetWidth,148/frame.offsetHeight);
      const origin=frame.getBoundingClientRect();
      for(const card of canvas.querySelectorAll('.macro-node')) {
        const rect=card.getBoundingClientRect();
        ctx.fillStyle=card.getAttribute('aria-pressed')==='true'?'#ffe7a7':'#76cfbc';
        ctx.fillRect(10+(rect.left-origin.left)*scale/zoom,10+(rect.top-origin.top)*scale/zoom,
          Math.max(3,card.offsetWidth*scale),Math.max(2,card.offsetHeight*scale));
      }
      ctx.strokeStyle='#aac6e8';
      const box=viewport.getBoundingClientRect();
      ctx.strokeRect(10+(box.left-origin.left)*scale/zoom,10+(box.top-origin.top)*scale/zoom,
        box.width*scale/zoom,box.height*scale/zoom);
      map.onclick=event=>{
        camera.x=viewport.clientWidth/2-((event.offsetX*2-10)/scale+frame.offsetLeft)*zoom;
        camera.y=viewport.clientHeight/2-((event.offsetY*2-10)/scale+frame.offsetTop)*zoom;
        paint();
      };
    }
    map.onpointerdown=event=>event.stopPropagation();
    function paint() {
      canvas.style.transform = 'translate(' + camera.x + 'px,' + camera.y + 'px) scale(' + zoom + ')';
      viewport.style.backgroundPosition = camera.x + 'px ' + camera.y + 'px, center';
      const period = Math.max(9, 23 * zoom);
      viewport.style.backgroundSize = period + 'px ' + period + 'px, cover';
      paintMap();
      tools.querySelector('output').textContent = Math.round(zoom * 100) + '%';
    }
    function fit(initial = false) {
      const rect = canvas.getBoundingClientRect();
      draw();
      const boxes = [frame.getBoundingClientRect(), frame.firstElementChild.getBoundingClientRect()];
      const scale = camera ? zoom : 1;
      const left = (Math.min(...boxes.map(box => box.left)) - rect.left) / scale;
      const top = (Math.min(...boxes.map(box => box.top)) - rect.top) / scale;
      const width = (Math.max(...boxes.map(box => box.right)) - rect.left) / scale - left;
      const height = (Math.max(...boxes.map(box => box.bottom)) - rect.top) / scale - top;
      const available = viewport.clientWidth - 64;
      const vertical = viewport.clientHeight - 112;
      zoom = Math.max(initial ? .76 : .04, Math.min(1, available / width, vertical / height));
      camera = {x: Math.max(28, (viewport.clientWidth - width * zoom) / 2) - left * zoom,
        y: Math.max(20, (viewport.clientHeight - 50 - height * zoom) / 2) - top * zoom};
      paint();
      draw();
    }
    function magnify(next, x = viewport.clientWidth / 2, y = viewport.clientHeight / 2) {
      next = Math.max(.04, Math.min(2.5, next));
      camera.x = x - (x - camera.x) * next / zoom;
      camera.y = y - (y - camera.y) * next / zoom;
      zoom = next;
      paint();
    }
    const pointers = new Map();
    let drag, pinch, moved = false;
    function distance() {
      const [a, b] = pointers.values();
      return Math.hypot(a.x - b.x, a.y - b.y);
    }
    viewport.addEventListener('pointerdown', event => {
      if (event.button > 1 || event.target.closest('summary,.macro-picker,.macro-stops')) return;
      const card = event.target.closest('.macro-node');
      pointers.set(event.pointerId, {x: event.clientX, y: event.clientY});
      if (pointers.size === 2 && !drag?.card) {
        pinch = distance();
        drag = null;
        return;
      }
      if (pointers.size > 1) return;
      moved = false;
      const active = card && !panMode && event.button === 0 ? card : null;
      drag = { id: event.pointerId, card: active, x: event.clientX, y: event.clientY,
        start: active ? draft.positions?.[active.dataset.id] || {x:0,y:0} : {...camera} };
      (card || viewport).setPointerCapture(event.pointerId);
    });
    viewport.addEventListener('pointermove', event => {
      if (!pointers.has(event.pointerId)) return;
      pointers.set(event.pointerId, {x: event.clientX, y: event.clientY});
      if (pinch && pointers.size === 2) {
        const [a,b] = pointers.values();
        const rect = viewport.getBoundingClientRect();
        const next = distance();
        magnify(zoom * next / pinch, (a.x+b.x)/2 - rect.left, (a.y+b.y)/2 - rect.top);
        pinch = next;
        moved = true;
        return;
      }
      if (!drag || drag.id !== event.pointerId) return;
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      if (!moved && Math.hypot(dx,dy) < 4) return;
      moved = true;
      viewport.classList.add('is-panning');
      if (drag.card) {
        drag.point = {x: drag.start.x + dx/zoom, y: drag.start.y + dy/zoom};
        place(drag.card, drag.point);
        draw();
      } else {
        camera = {x: drag.start.x + dx, y: drag.start.y + dy};
        paint();
      }
    });
    function finish(event) {
      pointers.delete(event.pointerId);
      if (pointers.size < 2) pinch = null;
      if (drag?.id !== event.pointerId) return;
      viewport.classList.remove('is-panning');
      if (drag.point) {
        updateDraft(() => {
          draft.positions ??= {};
          draft.positions[drag.card.dataset.id] = drag.point;
        }, false);
      }
      drag = null;
    }
    for (const type of ['pointerup','pointercancel','lostpointercapture']) viewport.addEventListener(type, finish);
    viewport.addEventListener('click', event => {
      if (event.detail && event.target.closest('.macro-node') && (moved || panMode)) event.stopPropagation();
    }, true);
    viewport.addEventListener('wheel', event => {
      if (event.target.closest('.macro-picker')) return;
      event.preventDefault();
      const rect = viewport.getBoundingClientRect();
      if (event.ctrlKey || event.metaKey) {
        magnify(zoom * Math.exp(-event.deltaY * .005), event.clientX - rect.left, event.clientY - rect.top);
      } else {
        camera.x -= event.shiftKey ? event.deltaY : event.deltaX;
        camera.y -= event.shiftKey ? 0 : event.deltaY;
        paint();
      }
    }, {passive:false});
    function tool(symbol, title, action) {
      const el = button(symbol, action);
      el.title = title;
      el.setAttribute('aria-label', title);
      return el;
    }
    const pan = tool('✥', 'Mode geser canvas', () => {
      panMode = !panMode;
      syncMode();
    });
    function syncMode() {
      pan.setAttribute('aria-pressed', String(panMode));
      viewport.classList.toggle('pan-only', panMode);
    }
    syncMode();
    tools.prepend(pan, tool('−','Zoom out',()=>magnify(zoom/1.2)), node('output'),
      tool('+','Zoom in',()=>magnify(zoom*1.2)), tool('⛶','Fit view',()=>fit()));
    if (!camera) fit(true);
    else { paint(); draw(); }
  }

  function restore(from, to) {
    if (!from.length) return;
    const version = draft.version;
    to.push(structuredClone(draft));
    draft = from.pop();
    // Undo changes the draft, never the server revision it is based on.
    if (version !== undefined) draft.version = version;
    autosaveDraft();
    redrawEditor();
  }
  function leave() {
    if (dirty() && !confirm('Buang perubahan draft yang belum disimpan?')) return;
    draft = null;
    write(accountKey + ':draft', null);
    view = 'list';
    flash = '';
    render();
  }
  window.addEventListener('beforeunload', (event) => {
    if (!dirty()) return;
    event.preventDefault();
    event.returnValue = '';
  });

  function targets(macro) {
    return macro.assignment.mode === 'allAccessible' ? bots : bots.filter(bot => macro.assignment.bots.includes(bot.name));
  }
  function describe(item) {
    const c = item.config;
    switch (item.type) {
      case 'Join': return 'Setelah bot siap';
      case 'Move': return c.direction+' · '+c.mode+' · '+c.seconds+' dtk';
      case 'Walk to': case 'Look at block': return [c.x,c.y,c.z].join(' / ');
      case 'Start auto hit': return c.target+' · '+c.reach+' blok · '+c.interval+' ms';
      case 'Record income': return c.variable+' · sesudah konfirmasi';
      case 'Enable auto eat': return 'Lapar ≤ '+c.food+' · '+(c.foodItem||'Otomatis');
      case 'Left click once': return c.target || 'Blok di arah pandang';
      case 'Use inventory': return c.item+' · slot '+c.slot;
      case 'World change': return (c.from || 'Dimensi mana saja') + ' → ' + (c.to || 'dimensi mana saja');
      case 'Teleported': return '≥ ' + c.distance + ' blok' + (c.world ? ' · ' + c.world : '');
      case 'Night / day': return c.period === 'Night' ? 'Memasuki malam' : 'Memasuki siang';
      case 'Block in range': return c.block ? c.block + ' · ' + c.radius + ' blok' : '';
      case 'Player leaves': return (c.player || 'Semua pemain') + ' · ' + c.radius + ' blok';
      case 'Mob leaves': return (c.entity || 'Semua mob') + ' · ' + c.radius + ' blok';
      case 'Timer': return 'Setiap ' + (c.seconds % 60 === 0 ? c.seconds / 60 + ' menit' : c.seconds + ' detik') + (c.jitter ? ' + 0–' + c.jitter + ' dtk' : '');
      case 'Schedule': return 'Setiap hari ' + c.time + ' · ' + c.zone;
      case 'Chat message': return c.contains;
      case 'Chat': return c.text;
      case 'Wait': return c.seconds + ' detik';
      case 'If': return c.check === 'Has an item' ? c.minimum + '× ' + (c.item || '').replace(/^minecraft:/, '').replaceAll('_', ' ') : c.check === 'Health is low' ? 'HP ≤ ' + c.hp : c.check;
      case 'Place block': return [c.item, c.x+' '+c.y+' '+c.z, c.world].filter(Boolean).join(' · ');
      case 'Hold item': return [c.item, c.customName, c.modelData!=='' && c.modelData!=null ? '#'+c.modelData : '', c.hand].filter(Boolean).join(' · ');
      case 'Hold left click': return (c.target || 'Arah pandang') + ' · maks ' + c.maxHold + ' detik';
      case 'Tool durability': return (c.item || c.hand) + ' · ≤ ' + c.remaining;
      case 'Wait for': return (c.title || 'Window opens') + ' · ' + c.timeout + ' detik';
      case 'Close GUI': return c.title || 'Tutup window macro';
      case 'Use GUI': return [c.item, c.title].filter(Boolean).join(' · ');
      case 'Repeat': return c.repeatMode === 'Fixed count' ? c.count + ' kali' : c.repeatMode + ' · ' + c.check;
      case 'For each': return c.collection + ' → ' + c.binding;
      case 'One at a time': return c.task;
      case 'Set variable': return c.name + ' · ' + c.source;
      case 'Damaged': return '≥ ' + c.damage + ' HP';
      case 'Window opens': return [c.title, c.windowType].filter(Boolean).join(' · ');
      case 'Item appears':
      case 'Item disappears': return '≥ ' + (c.amount ?? 1) + '× ' + c.item;
      default: return c.player || Object.values(c).filter(v=>v!=='' && v!=null && typeof v!=='object').slice(0,3).join(' · ');
    }
  }

  function rows(items, container) {
    container.replaceChildren();
    if (!items.length) {
      const empty = node('div', 'macro-empty');
      empty.append(node('strong', '', macros.length ? 'Tidak ada hasil' : 'Belum ada macro'),
        macros.length ? button('Reset filter', () => { filter = 'All'; query = ''; render(); }) : button('New macro', newMacro, 'p'));
      container.append(empty);
      return;
    }
    const table = node('table', 'macro-table');
    const heading = table.createTHead().insertRow();
    for (const title of ['Macro', 'Runs when', 'Stops when', 'Bots', 'Status', 'Last run', 'Auto', 'Aksi']) {
      const cell = node('th', '', title);
      cell.scope = 'col';
      heading.append(cell);
    }
    const body = table.createTBody();
    for (const macro of items) {
      const row = body.insertRow();
      const affected = targets(macro);
      const actions = node('details', 'macro-menu');
      const summary = node('summary', '', '⋯');
      summary.setAttribute('aria-label', 'Aksi ' + macro.name);
      actions.append(summary, button('Edit', () => open(macro)), button('Duplicate', () => {
        const copy = { ...structuredClone(macro), id: crypto.randomUUID(), name: macro.name + ' (salinan)', auto:false };
        delete copy.version;
        open(copy, '');
        autosaveDraft();
      }), window.BotMCMacroDemo ? disabled('Run now') : button('Run now',() => serverAction('run',macro.id,{version:macro.version})),
        window.BotMCMacroDemo ? disabled('Stop') : button('Stop',() => serverAction('stop',macro.id)), button('Delete', () => {
        if (!confirm('Hapus “' + macro.name + '”' + (window.BotMCMacroDemo ? ' dari browser ini?' : ' dari akun dan hentikan semua run-nya?'))) return;
        if (!window.BotMCMacroDemo) { void serverAction('delete',macro.id,{version:macro.version}); return; }
        const next = macros.filter(item => item.id !== macro.id);
        if (!write(accountKey, next)) { notify('Penyimpanan browser tidak tersedia.'); return; }
        macros = next;
        render();
      }));
      const name = node('div', 'macro-cell-name');
      name.append(button(macro.name, () => open(macro), 'macro-link'), node('small', '', count(macro.steps) + ' step'));
      const botDetails = node('details', 'macro-bot-details');
      botDetails.append(node('summary', '', macro.assignment.mode === 'allAccessible'
        ? 'Semua bot (' + affected.length + ')' : affected.map(bot => bot.name).join(', ') || '—'));
      const botList = node('ul');
      for (const bot of affected) botList.append(node('li', '', bot.name + ' · ' + bot.state));
      if (affected.length) botDetails.append(botList);
      else botDetails.append(node('p', '', 'Tidak ada bot yang tersedia.'));
      const values = [
        name, node('span', 'macro-chip macro-trigger', macro.trigger.type + (describe(macro.trigger) ? ' · ' + describe(macro.trigger) : '')),
        macro.stops.map(item => item.type).join(', ') || '—',
        botDetails,
        statusOf(macro), lastRun.get(macro.id) || '—', autoControl(macro, false), actions,
      ];
      values.forEach((value, index) => {
        const cell = row.insertCell();
        cell.dataset.label = heading.cells[index].textContent;
        if (typeof value === 'string') cell.textContent = value;
        else cell.append(value);
      });
    }
    container.append(table);
  }

  const symbol = name => window.BotModules?.icon(name) || node('span','','·');
  const iconMap = {
    Join:'plug-connected','World change':'world',Teleported:'route',Timer:'clock',Schedule:'calendar-clock',
    'Night / day':'sun-moon',Death:'skull',Damaged:'heart-broken','Bot stops moving':'player-pause',
    'Tool durability':'tool','Chat message':'message','Player joins':'user-plus','Window opens':'browser',
    'Sign opens':'sign-right','Dialog opens':'messages','Player appears':'user-scan','Player leaves':'user-minus',
    'Mob appears':'ghost','Mob leaves':'ghost-off','Block in range':'cube','Block broken':'cube-off',
    'Inventory full':'backpack','Item appears':'package-import','Item disappears':'package-export',
    Chat:'message-circle','Write on sign':'edit','Left click once':'pick','Hold left click':'mouse',
    'Release left click':'mouse-off','Right click once':'hand-click','Place block':'box','Hold right click':'hand-stop',
    'Release right click':'hand-off','Use GUI':'layout-grid','Use inventory':'layout-list','Close GUI':'square-x',
    'Hold item':'hand-grab','Swap hands':'arrows-exchange',Drop:'arrow-down','Drop all':'trash',Move:'walk',
    'Walk to':'map-pin',Look:'eye','Look at entity':'focus','Look at block':'cube-3d-sphere','Look at variable':'variable',
    'Sneak once':'arrow-down-right','Hold sneak':'arrow-bar-down','Release sneak':'arrow-bar-up','Jump once':'arrow-up',
    'Hold jump':'chevrons-up','Release jump':'chevrons-down','Enable auto eat':'apple','Disable auto eat':'player-stop',
    Wait:'hourglass','Wait for':'clock',If:'git-branch',Repeat:'repeat','For each':'list-details','One at a time':'lock',
    'Set variable':'math-function','Start fishing':'fish','Stop fishing':'fish-off','Start auto hit':'target',
    'Stop auto hit':'target-off','Record income':'report-money',Login:'key',Destination:'compass',Hotbar:'layout-grid',
    'Open menu':'browser','Click slot':'hand-click',Command:'terminal',Inventory:'backpack',
  };
  const queryParams=new URLSearchParams(location.search);
  function botHead(bot) {
    const head=node('span','bot-head',bot.name.slice(0,1).toUpperCase());
    const name=bot.username || bot.name;
    function fallback() {
      if (!/^[A-Za-z0-9_]{3,16}$/.test(name)) return;
      const img=node('img');
      img.referrerPolicy='no-referrer';
      img.alt='';
      img.onload=()=>head.replaceChildren(img);
      img.src='https://minotar.net/helm/'+encodeURIComponent(name)+'/32';
    }
    if (bot.head && typeof drawMinecraftHead==='function') {
      const canvas=node('canvas');
      canvas.width=canvas.height=32;
      head.replaceChildren(canvas);
      drawMinecraftHead(canvas,bot.head,fallback);
    } else fallback();
    return head;
  }

  function selectBots(options, current, change) {
    const picker = select(options.map(bot => bot.name), current, change);
    for (const [index, option] of Array.from(picker.options).entries()) {
      option.textContent = options[index].displayName;
    }
    return picker;
  }

  function botAssignment(assigned) {
    const group=node('div','macro-assignment');
    const names=assigned.map(b=>b.name);
    const summary=button('',()=>popup.showPopover(),'bot-summary');
    summary.setAttribute('aria-label','Pilih bot');
    const heads=node('span','head-stack');
    for(const b of assigned.slice(0,3)) heads.append(botHead(b));
    summary.append(heads,node('span','',draft.assignment.mode==='allAccessible'?'Semua ('+names.length+')':
      names.length===1?assigned[0].displayName:names.length?names.length+' bot':'Pilih bot'),symbol('chevrons-down'));
    const popup=node('div','bot-picker');
    popup.popover='auto';
    const search=node('input');
    search.type='search';
    search.placeholder='Cari bot…';
    const options=node('div','bot-options');
    const checked=new Set(draft.assignment.bots);
    const all=node('input');
    all.type='checkbox';
    all.checked=draft.assignment.mode==='allAccessible';
    const allLabel=node('label');
    allLabel.append(all,'Semua bot yang dapat diakses');
    function refreshChoices() {
      options.replaceChildren();
      for (const bot of bots) {
        if (!bot.displayName.toLowerCase().includes(search.value.toLowerCase())) continue;
        const row=node('label','bot-option');
        const box=node('input');
        box.type='checkbox';
        box.checked=all.checked || checked.has(bot.name);
        box.disabled=all.checked;
        box.onchange=()=>box.checked?checked.add(bot.name):checked.delete(bot.name);
        const copy=node('span');
        copy.append(node('strong','',bot.displayName),node('small','',(bot.auth==='microsoft'?'Microsoft':'Offline')+' · '+bot.state));
        row.append(botHead(bot),copy,box);
        options.append(row);
      }
      if (!options.childElementCount) options.append(node('small','','Bot tidak ditemukan'));
    }
    search.oninput=all.onchange=refreshChoices;
    popup.append(search,allLabel,options,button('Terapkan',()=>{
      popup.hidePopover();
      updateDraft(()=>{draft.assignment={mode:all.checked?'allAccessible':'explicit',
        bots:all.checked?[]:bots.filter(b=>checked.has(b.name)).map(b=>b.name)};});
    },'p'));
    popup.addEventListener('toggle',()=>{
      if (!popup.matches(':popover-open')) return;
      refreshChoices();
      const rect=summary.getBoundingClientRect();
      popup.style.left=Math.max(8,Math.min(rect.left,innerWidth-popup.offsetWidth-10))+'px';
      popup.style.top=Math.max(8,Math.min(rect.bottom+6,innerHeight-popup.offsetHeight-10))+'px';
      if (!smallScreen.matches) search.focus();
    });
    group.append(summary,popup);
    return group;
  }

  function lobbyCard(type,title,subtitle,click) {
    const card=button('',click,'lobby-card');
    card.dataset.kind=type;
    card.append(symbol(iconMap[type] || 'login'),node('strong','',title),node('small','',subtitle));
    return card;
  }
  const lobbyLabels={Login:'/login',Wait:'Jeda',Destination:'Tujuan',Command:'Perintah',Hotbar:'Pilih hotbar',
    'Open menu':'Buka menu','Click slot':'Klik slot','World change':'Tunggu dunia',Inventory:'Tunggu item'};
  function lobbyPreview(host,bot) {
    if (!bot || window.BotMCMacroDemo) return;
    host.replaceChildren();
    const strip=node('div','lobby-strip');
    host.append(strip);
    const edit=type=>openLobby(bot.name,type);
    const start=button('Login & Lobi',()=>edit('Login'),'lobby-link');
    start.prepend(botHead(bot));
    strip.append(start);
    request({action:'lobby',bot:bot.name}).then(data=>{
      if(!strip.isConnected) return;
      strip.append(lobbyCard('Join',data.auth==='microsoft'?'Microsoft':'Offline',data.username,()=>edit('Account')));
      for(const step of data.steps) {
        const info=step.type==='Login'?(data.hasPassword?'••••••••':'Opsional'):step.type==='Wait'?step.seconds+' detik':
          step.server || step.item || (step.slot!=null?'Slot '+step.slot:'Saat masuk');
        strip.append(lobbyCard(step.type,lobbyLabels[step.type],info,()=>edit(step.type)));
      }
      if(!data.steps.some(s=>['Destination','Click slot','World change'].includes(s.type))) {
        strip.append(lobbyCard('Destination','Tetap di lobi','+ Tujuan',()=>edit('Destination')));
      }
      strip.append(button('+ Node',()=>edit('add')));
    }).catch(e=>{start.title=e.message;});
  }

  function openLobby(preferred,focus) {
    if(!bots.length) return notify('Tambahkan bot terlebih dahulu.');
    const dlg=node('dialog','macro-lobby flow-dialog');
    const head=node('div','macro-toolbar');
    const picker=selectBots(bots,bots.find(b=>b.name===preferred)?.name || bots[0].name,()=>load());
    const flow=node('div','auth-flow');
    const inspector=node('div','auth-inspector');
    const status=node('output');
    const save=button('Simpan macro lobi',submit,'p');
    const reset=button('Restore default',()=>{
      if (!data) return;
      steps=structuredClone(data.defaults);
      password.value='';
      draw(data.auth === 'microsoft' ? 'Account' : 'Login');
    });
    const footer=node('div','macro-toolbar');
    const password=input('password','',()=>{});
    password.autocomplete='new-password';
    password.maxLength=128;
    let data,steps,seq=0;
    head.append(node('h2','','Login & Lobi'),picker,button('Tutup',()=>dlg.close()));
    footer.append(reset,status,save);
    dlg.append(head,flow,inspector,footer);
    panel.append(dlg);
    dlg.onclose=()=>dlg.remove();
    dlg.showModal();
    function draw(active) {
      flow.replaceChildren();
      inspector.replaceChildren();
      const ms=data.auth==='microsoft';
      flow.append(lobbyCard('Join',ms?'Microsoft':'Offline',data.username,()=>draw('Account')));
      for (const step of steps) {
        const info=step.type==='Login'?(password.value || data.hasPassword?'Tersimpan':'Opsional'):
          step.type==='Wait'?step.seconds+' detik':step.server || step.item || (step.slot!=null?'Slot '+step.slot:'Koneksi');
        const card=lobbyCard(step.type,lobbyLabels[step.type],info,()=>draw(step.type));
        card.setAttribute('aria-pressed',String(active===step.type));
        flow.append(card);
      }
      flow.append(button('+ Node',()=>draw('add')));
      const current=steps.find(step=>step.type===active);
      const available=Object.keys(lobbyLabels).filter(type => !(ms && type==='Login') && !steps.some(step=>step.type===type));
      const hasTarget=steps.some(s=>['Destination','Click slot','World change'].includes(s.type));
      status.textContent=(hasTarget?'':'Tetap di lobi · ')+'Berlaku saat koneksi berikutnya';
      if(active==='Account') {
        inspector.append(node('strong','',data.username+' · '+data.server),
          node('p','',ms?'Autentikasi perangkat melalui My Bot.':'Username mengikuti konfigurasi My Bot.'));
        const account=node('a','','Buka My Bot');
        account.href='/member?view=bots';
        inspector.append(account);
      } else if(current) {
        const remove=button('Hapus '+lobbyLabels[active],()=>{
          steps=steps.filter(step=>step!==current);
          if(active==='Login') password.value='';
          draw('add');
        });
        inspector.append(node('strong','',lobbyLabels[active]));
        if(active==='Login') inspector.append(label('Password /login server',password));
        if(active==='Destination') inspector.append(label('Server tujuan',select(['Survival','Acid'],current.server,value=>{current.server=value;draw(active);})));
        const field={Wait:['seconds','Detik (1–60)'],Command:['text','Perintah server'],Hotbar:['slot','Slot 0–8'],
          'Click slot':['slot','Slot menu 0–53'],Inventory:['item','ID item konfirmasi']}[active];
        if(field) {
          const [key,caption]=field;
          const numeric=['seconds','slot'].includes(key);
          const control=input(numeric?'number':'text',current[key],()=>{});
          control.oninput=()=>{current[key]=numeric?control.valueAsNumber:control.value;};
          inspector.append(label(caption,control));
        }
        if(active==='Open menu') inspector.append(node('span','','Pasangkan dengan Klik slot untuk mengganti Tujuan otomatis.'));
        if(active==='World change') inspector.append(node('span','','Tunggu konfirmasi perpindahan dunia dari server.'));
        inspector.append(remove);
      } else {
        for(const type of available){
          inspector.append(button('+ Tambah '+lobbyLabels[type],()=>{
            const defaults={Wait:{seconds:3},Destination:{server:'Survival'},Hotbar:{slot:data.hotbar??4},
              'Click slot':{slot:data.slot??11},Command:{text:''},Inventory:{item:''}};
            steps.push({type,...defaults[type]});
            const order=Object.keys(lobbyLabels);
            steps.sort((a,b)=>order.indexOf(a.type)-order.indexOf(b.type));
            draw(type);
          }));
        }
      }
      flow.querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest',inline:'nearest'});
    }
    async function load() {
      const current=++seq;
      data=null;
      flow.replaceChildren();
      inspector.replaceChildren();
      password.value='';
      save.disabled=true;
      try {
        const result=await request({action:'lobby',bot:picker.value});
        if(current!==seq || !dlg.isConnected) return;
        data=result;
        steps=result.steps;
        password.placeholder=result.hasPassword?'Tersimpan · kosongkan untuk mempertahankan':'Opsional';
        draw(focus === 'Login' && result.auth === 'microsoft' ? 'Account' : (focus || (result.auth === 'microsoft' ? 'Account' : 'Login')));
        save.disabled=false;
      } catch(e){status.textContent=e.message;}
    }
    async function submit() {
      save.disabled=picker.disabled=flow.inert=inspector.inert=reset.disabled=true;
      try{
        await request({action:'saveLobby',bot:picker.value,revision:data.revision,steps,password:password.value});
        if(!dlg.isConnected)return;
        dlg.close();
        render();
        notify('Macro lobi '+picker.value+' tersimpan.');
      }catch(e){status.textContent=e.message;}
      finally{save.disabled=picker.disabled=flow.inert=inspector.inert=reset.disabled=false;}
    }
    void load();
  }

  function modal(title) {
    const dlg=node('dialog','bot-settings');
    const header=node('header');
    header.append(node('strong','',title),button('Tutup',()=>dlg.close()));
    dlg.append(header);
    dlg.onclose=()=>dlg.remove();
    panel.append(dlg);
    dlg.showModal();
    return dlg;
  }

  function showHistory(id) {
    const dlg=modal('Riwayat eksekusi');
    const history=[];
    let before;
    const entries=node('section','macro-history');
    const search=node('input');
    search.type='search';
    search.placeholder='Cari bot, macro, atau status';
    const draw=()=>{
      entries.replaceChildren();
      for(const run of history) {
        if(id && run.macro!==id) continue;
        const name=macros.find(m=>m.id===run.macro)?.name || 'Macro terhapus';
        const heading=[name,run.bot,run.mode,run.state].join(' · ');
        if(!heading.toLowerCase().includes(search.value.toLowerCase())) continue;
        const detail=node('details');
        const stamp=new Date(run.start).toLocaleString('id-ID');
        detail.append(node('summary','',heading),node('small','',stamp),
          node('pre','',run.log.filter(line=>!line.startsWith('@node:')).join('\n')));
        entries.append(detail);
      }
      if(!entries.childElementCount) entries.append(node('p','','Belum ada eksekusi yang cocok.'));
    };
    search.oninput=draw;
    const more=button('Muat lagi',loadPage);
    const status=node('output');
    dlg.append(search,entries,status,more);
    async function loadPage() {
      more.disabled=true;
      status.textContent='Memuat…';
      try {
        const page=await request({action:'history',macro:id,before});
        history.push(...page.runs);
        before=page.before;
        more.hidden=!before;
        status.textContent='';
        draw();
      } catch(e) {status.textContent=e.message;}
      finally {more.disabled=false;}
    }
    loadPage();
  }

  async function library() {
    const dlg=modal('Template macro');
    const status=node('output');
    async function load(macro) {
      try {
        const result=await request({action:'import',macro});
        if(!dlg.isConnected) return;
        dlg.close();
        open(result.macro,'');
        autosaveDraft();
        notify('Draf impor · periksa langkah dan pilih bot sebelum menyimpan.');
      } catch(error) {status.textContent=error.message;}
    }
    function template(name,steps) {
      const entry=button(name,()=>load({name,steps,trigger:make('Join'),stops:[]}));
      dlg.append(entry);
    }
    dlg.append(node('h4','','Bawaan'));
    template('Pancing & makan',[make('Enable auto eat'),make('Start fishing')]);
    template('Mob di depan bot',[make('Start auto hit')]);
    template('Jeda pancing 30 detik',[make('Stop fishing'),{...make('Wait'),config:{seconds:30}},make('Start fishing')]);
    const file=node('input');
    file.type='file';
    file.accept='.json,application/json';
    file.onchange=async()=>{
      if(!file.files.length)return;
      try {
        if(file.files[0].size>120000) throw Error('Ukuran JSON maksimum 120 KB.');
        await load(JSON.parse(await file.files[0].text()));
      }catch(error){status.textContent=error.message;}
    };
    dlg.append(label('Impor JSON',file),status,node('h4','','Komunitas server'));
    try {
      const {templates}=await request({action:'gallery'});
      if(!templates.length) dlg.append(node('small','','Belum ada template yang dibagikan.'));
      for(const item of templates) {
        const row=node('p');
        row.append(button(item.macro.name,()=>load(item.macro)),node('small','',' · '+count(item.macro.steps)+' langkah '));
        if(item.mine) row.append(button('Tarik',async()=>{
          try { await request({action:'unpublish',id:item.id});row.remove(); }
          catch(error){status.textContent=error.message;}
        }));
        dlg.append(row);
      }
    }catch(error){status.textContent=error.message;}
  }

  async function share(publish) {
    if(dirty() || !draft.version) return notify('Simpan macro terlebih dahulu.');
    try {
      const body={id:draft.id,version:draft.version};
      const {macro}=await request({...body,action:'export'});
      const text=JSON.stringify(macro,null,2);
      const dlg=modal(publish?'Bagikan ke semua member':'Ekspor JSON');
      dlg.append(node('p','','Periksa isi dan pastikan tidak ada data pribadi.'),node('pre','template-preview',text),
        button(publish?'Publikasikan':'Unduh JSON',async()=>{
          try {
            if(publish) await request({...body,action:'publish'});
            else {
              const a=node('a');
              a.href=URL.createObjectURL(new Blob([text],{type:'application/json'}));
              a.download='BotMC-macro.json';
              a.click();
              setTimeout(()=>URL.revokeObjectURL(a.href),1000);
            }
            dlg.close();
            notify(publish?'Template dipublikasikan.':'JSON siap.');
          } catch(error){dlg.append(node('p','macro-error',error.message));}
        },'p'));
    } catch(error){notify(error.message);}
  }

  async function pauseAll() {
    if(!bots.length || !confirm('Jeda semua otomatisasi pada '+bots.length+' bot Anda? Lanjutkan per bot di My Bot.')) return;
    const result=await Promise.allSettled(bots.map(bot=>request({action:'automation',bot:bot.name,command:'pause'})));
    const failed=result.filter(item=>item.status==='rejected').length;
    notify(failed?failed+' bot gagal dijeda. Cek My Bot.':'Semua otomatisasi dijeda.');
  }

  let liveRuns=[];
  function highlightRun() {
    if (!draft || view!=='editor') return;
    const live=liveRuns.find(row=>row.macro===draft.id && row.bot===chosenBot);
    const run=serverRuns.find(row=>row.macro===draft.id && row.bot===chosenBot);
    const failed=!live && run?.state==='Failed'?run.log.find(line=>line.startsWith('@node:'))?.slice(6):null;
    for(const card of panel.querySelectorAll('.macro-node')) {
      const current=live && card.dataset.id===live.node;
      card.classList.toggle('is-running',!!current);
      card.classList.toggle('is-failed',card.dataset.id===failed);
      card.querySelector('.node-progress,.node-failure')?.remove();
      if(current) {
        const progress=node('progress','node-progress');
        const item=locateStep(draft.steps,live.node)?.item;
        if(item?.config.seconds) {
          progress.max=item.config.seconds*1000;
          progress.value=Math.min(progress.max,Date.now()-live.at);
        }
        card.append(progress);
      } else if(card.dataset.id===failed) card.append(node('span','node-failure',run.log.at(-1)));
    }
    for(const wire of panel.querySelectorAll('[data-edge]')) wire.classList.toggle('active-edge',wire.dataset.edge===live?.node);
  }

  function listScreen() {
    const top = node('div', 'macro-toolbar');
    const title = node('h2', '', 'Macros');
    const search = node('input');
    search.type = 'search';
    search.placeholder = 'Cari macro';
    search.setAttribute('aria-label', 'Cari macro');
    search.value = query;
    top.append(title, search);
    if (!window.BotMCMacroDemo) top.append(button('Macro lobi', ()=>openLobby(queryParams.get('bot'))));
    if (!window.BotMCMacroDemo) top.append(button('Template',library),button('Riwayat',()=>showHistory()),button('Stop semua',pauseAll,'module-stop'));
    top.append(button('+ New macro', newMacro, 'p'));
    const tabs = node('div', 'macro-filters');
    const table = node('div', 'macro-table-wrap');
    const refresh = () => {
      const matches = macros.filter(item => item.name.toLowerCase().includes(query.trim().toLowerCase()));
      rows(matches.filter(matchesFilter), table);
    };
    search.addEventListener('input', () => { query = search.value; refresh(); });
    for (const name of filters) {
      const tab = button(name, () => {
        filter = name;
        for (const item of tabs.children) item.setAttribute('aria-pressed', String(item === tab));
        refresh();
      });
      tab.setAttribute('aria-pressed', String(name === filter));
      tabs.append(tab);
    }
    const ribbon=node('div','lobby-ribbon');
    lobbyPreview(ribbon,bots.find(b=>b.name===queryParams.get('bot'))||bots[0]);
    panel.append(top,ribbon, node('p','macro-summary',macros.length + ' macro · ' + macros.filter(m => m.auto).length + ' Auto'), tabs, table);
    refresh();
  }

  function validate(macro) {
    const errors = new Map();
    if (!macro.name.trim()) errors.set('name', 'Isi nama macro.');
    if (macro.assignment.mode === 'explicit' && targets(macro).length !== macro.assignment.bots.length) {
      errors.set('bots', 'Hapus bot yang aksesnya sudah berubah.');
    }
    if (macro.assignment.mode === 'explicit' && !targets(macro).length) errors.set('bots', 'Pilih minimal satu bot.');
    function check(item) {
      if (item.cut) errors.set('cut','Sambungkan kembali jalur yang terputus sebelum menyimpan.');
      for (const [key, caption, type, , optional] of options(item)) {
        const value = item.config[key];
        let message;
        if (!optional && (value === '' || value == null)) message = 'Isi ' + caption.toLowerCase() + '.';
        if (type === 'number' && value !== '') {
          const signed = ['x', 'y', 'z', 'yaw', 'pitch'].includes(key);
          const lower = ['seconds', 'timeout', 'maxHold', 'count', 'limit', 'amount', 'minimum'].includes(key) ? 1 : 0;
          const numeric = Number(value);
          if (!Number.isFinite(numeric) || (!signed && numeric < lower)) message = caption + ' di luar batas.';
          if (item.config.check === 'Time of day' && ['fromTick','toTick'].includes(key) &&
              (!Number.isInteger(numeric) || numeric < 0 || numeric > 23999)) message = 'Isi tick bulat antara 0 dan 23999.';
          if (key === 'radius' && (item.type === 'Block in range' || item.config.check === 'Block in range') &&
              (!Number.isInteger(numeric) || numeric < 1 || numeric > 32)) message = 'Isi radius bulat antara 1 dan 32 blok.';
          if (key === 'radius' && item.config.check === 'Near a spot' && numeric > 128) message = 'Radius maksimum 128 blok.';
          if (key === 'distance' && item.type === 'Teleported' && (numeric < 1 || numeric > 60000000)) {
            message = 'Isi jarak antara 1 dan 60000000 blok.';
          }
        }
        const template = key === 'value' && String(value).includes('{{');
        if (key === 'value' && !template && item.config.valueType === 'Number' && (!String(value).trim() || !Number.isFinite(Number(value)))) {
          message = 'Masukkan angka yang valid.';
        }
        if (key === 'value' && !template && item.config.valueType === 'Boolean' && !/^(true|false)$/i.test(value ?? '')) {
          message = 'Gunakan true atau false.';
        }
        if (key === 'zone' && value) {
          try { new Intl.DateTimeFormat('id', { timeZone: value }); }
          catch { message = 'Zona waktu tidak dikenal.'; }
        }
        if (message) {
          if (!errors.has(item.id)) errors.set(item.id, {});
          errors.get(item.id)[key] = message;
        }
      }
      if (item.yes) [...item.yes, ...item.no].forEach(check);
      if (item.body) item.body.forEach(check);
    }
    [macro.trigger, ...macro.stops, ...macro.steps].forEach(check);
    return errors;
  }
  async function save() {
    const errors = validate(draft);
    if (!targets(draft).length) return notify('Pilih minimal satu bot.');
    if (errors.size) { redrawEditor(); notify(errors.get('cut') || 'Periksa field dan node yang ditandai.'); return; }
    const existing = macros.some(item => item.id === draft.id);
    if (!window.BotMCMacroDemo) {
      const editing = draft;
      const snapshot = structuredClone(draft);
      const result = await serverAction('save', snapshot.id, {macro:snapshot});
      if (!result) return;
      if (draft === editing) {
        draft.version = result.macro.version;
        baseline = JSON.stringify(result.macro);
        if (dirty()) autosaveDraft();
        else write(accountKey + ':draft',null);
        redrawEditor();
        notify('Disimpan · ' + draft.name);
      }
      return;
    }
    const next = existing ? macros.map(item => item.id === draft.id ? draft : item) : [...macros, draft];
    if (!write(accountKey, next)) { notify('Penyimpanan browser tidak tersedia.'); return; }
    macros = structuredClone(next);
    baseline = JSON.stringify(draft);
    write(accountKey + ':draft', null);
    redrawEditor();
    notify((existing ? 'Disimpan · ' : 'Dibuat · ') + draft.name);
  }

  function picker(title, role, choose, depth = 0) {
    const menu = node('details', 'macro-add');
    const summary = node('summary', '', title);
    summary.setAttribute('aria-label', title === '+' ? 'Sisip step' : title);
    const list = node('div', 'macro-picker');
    const search = node('input');
    search.type = 'search';
    search.placeholder = role === 'step' ? 'Cari step…' : 'Cari kondisi…';
    search.setAttribute('aria-label', search.placeholder);
    const items = node('div', 'macro-picker-items');
    list.append(search, items);
    menu.append(summary, list);
    if (role === 'step' && count(draft.steps) >= 100) {
      list.replaceChildren(node('span', '', 'Maksimum 100 step'));
      return menu;
    }
    let category;
    if (role==='step' && copiedSteps.length) items.append(button('Tempel rangkaian',()=>choose('Paste')));
    for (const type of catalog[role]) {
      if ((type === 'If' || blocks.includes(type)) && depth >= 8) continue;
      if (groups[role][type] !== category) {
        category = groups[role][type];
        items.append(node('small', 'macro-picker-group', category));
      }
      const option=button(type,()=>choose(type));
      option.prepend(symbol(iconMap[type]||'plug-connected'));
      items.append(option);
    }
    search.addEventListener('input', () => {
      const query = search.value.trim().toLowerCase();
      for (const option of items.querySelectorAll('button')) option.hidden = !option.textContent.toLowerCase().includes(query);
      for (const heading of items.querySelectorAll('small')) {
        let next = heading.nextElementSibling;
        let visible = false;
        while (next?.tagName === 'BUTTON') {
          visible ||= !next.hidden;
          next = next.nextElementSibling;
        }
        heading.hidden = !visible;
      }
    });
    if (list.showPopover) {
      list.popover = 'auto';
      list.addEventListener('toggle', event => {
        if (event.newState === 'closed') menu.open = false;
      });
    }
    menu.addEventListener('toggle', () => {
      if (!menu.isConnected) return;
      if (!menu.open) {
        if (list.matches(':popover-open')) list.hidePopover();
        return;
      }
      if (list.showPopover) {
        list.showPopover();
        const anchor = summary.getBoundingClientRect();
        const box = list.getBoundingClientRect();
        const scale = box.width / list.offsetWidth;
        const top = anchor.bottom + box.height + 12 < innerHeight ? anchor.bottom + 6 : anchor.top - box.height - 6;
        list.style.left = Math.max(6, Math.min(anchor.left, innerWidth - box.width - 8)) / scale + 'px';
        list.style.top = Math.max(6, top) / scale + 'px';
      }
      search.focus({ preventScroll: true });
    });
    return menu;
  }
  let copiedSteps=[];
  function insertion(line, index, depth) {
    return picker('+', 'step', type => {
      if (type==='Paste') {
        const copies=structuredClone(copiedSteps);
        if (count(copies)+count(draft.steps)>100 || copies.some(item=>nesting(item)+depth>8)) return notify('Rangkaian melebihi batas.');
        function renew(item) {
          item.id=crypto.randomUUID();
          for(const child of [...item.body||[],...item.yes||[],...item.no||[]]) renew(child);
        }
        copies.forEach(renew);
        return updateDraft(()=>line.splice(index,0,...copies));
      }
      const entry = make(type);
      updateDraft(() => { line.splice(index, 0, entry); selection = entry.id; });
    }, depth);
  }

  function inventoryPicker(item) {
    const bot=chosenBot;
    const check=item.config.check;
    const menu=item.type==='Use GUI' || check==='Window slot holds item' ||
      (item.type==='Set variable' && item.config.source==='GUI price');
    const holder=node('div');
    const load=button((menu ? 'Baca menu ' : 'Baca item ')+bot,async()=>{
      load.disabled=true;
      try {
        const result=await request({action:'items',bot,menu});
        if (!holder.isConnected || chosenBot!==bot) return;
        const choices=result.items.filter(entry=>{
          if (item.type==='Use inventory' && (entry.slot<9 || entry.slot>44)) return false;
          if (['Hold item','Use inventory'].includes(item.type) && entry.protected &&
              !entry.customName && entry.modelData==null) return false;
          return true;
        });
        if (!choices.length) return notify('Belum ada item yang cocok di '+bot+'.');
        const picker=node('select');
        picker.append(new Option('Pilih item…',''));
        for (const [index,entry] of choices.entries()) {
          const model=entry.modelData==null ? '' : ' #'+entry.modelData;
          picker.append(new Option(entry.slot+' · '+(entry.customName || entry.item)+model,String(index)));
        }
        picker.onchange=()=>{
          if (picker.value==='') return;
          const entry=choices[Number(picker.value)];
          updateDraft(()=>{
            item.config.item=entry.item;
            item.config.customName=entry.customName;
            item.config.modelData=entry.modelData ?? '';
            if (options(item).some(([key])=>key==='slot')) item.config.slot=entry.slot;
          });
        };
        holder.replaceChildren(label('Item dari '+bot,picker));
      } catch (error) {
        if (holder.isConnected) notify(error.message);
      } finally { load.disabled=false; }
    });
    holder.append(load);
    return holder;
  }

  function editor() {
    const errors = validate(draft);
    const toolbar = node('div', 'macro-toolbar macro-editor-bar');
    const name = input('text', draft.name, value => updateDraft(() => { draft.name = value; }, false));
    name.id = 'macroName';
    name.addEventListener('keydown', event => { if (event.key === 'Enter') name.blur(); });
    name.placeholder = 'Nama macro';
    name.setAttribute('aria-label', 'Nama macro');
    if (errors.has('name')) name.setAttribute('aria-invalid', 'true');
    const assigned = targets(draft);
    const group = botAssignment(assigned);
    const actions = node('details', 'macro-menu');
    actions.append(node('summary', '', '⋯'),
      window.BotMCMacroDemo ? disabled('Run now') : button('Run now',() => {
        if (dirty()) return notify('Simpan perubahan sebelum Run now.');
        void serverAction('run',draft.id,{version:draft.version});
      }),
      window.BotMCMacroDemo ? disabled('Stop') : button('Stop',() => serverAction('stop',draft.id)),
      window.BotMCMacroDemo ? disabled('Dry run') : button('Dry run', async () => {
        const result = await serverAction('dry',draft.id,{macro:draft});
        if (result) notify('Dry run · ' + (result.trace.join(' → ') || 'Tidak ada step'));
      }));
    if (!window.BotMCMacroDemo) actions.append(button('Riwayat',()=>showHistory(draft.id)),button('Ekspor JSON',()=>share(false)),
      button('Bagikan template',()=>share(true)),button('Stop semua bot',pauseAll));
    const trigger = button(describe(draft.trigger) || draft.trigger.type, () => { selection = draft.trigger.id; redrawEditor(); }, 'macro-trigger');
    const back = button('‹ Macros', leave, 'macro-back');
    const brand = node('strong', 'macro-brand', 'BotMC');
    brand.prepend(document.querySelector('#memberNav [data-view="macros"] svg').cloneNode(true));
    actions.querySelector('summary').setAttribute('aria-label', 'Aksi macro');
    const identity = node('div', 'macro-identity');
    identity.append(brand, back, name);
    const scope = node('div', 'macro-scope');
    scope.append(group);
    if(window.BotMCMacroDemo) scope.append(trigger);
    const saveButton = button('Save', save, 'p');
    saveButton.disabled = !assigned.length;
    if (!assigned.length) saveButton.title = 'Pilih minimal satu bot';
    const testing = testControls(assigned);
    toolbar.append(identity, scope, testing, autoControl(draft, true), saveButton, actions);
    if (errors.has('name')) toolbar.append(node('small', 'macro-error', errors.get('name')));
    const stops = node('div', 'macro-stops');
    stops.setAttribute('aria-label', 'Stop conditions');
    for (const item of draft.stops) {
      const chip = button(item.type, () => { selection = item.id; redrawEditor(); }, 'macro-chip');
      if (errors.has(item.id)) chip.classList.add('macro-invalid');
      stops.append(chip);
    }
    stops.prepend(picker('+ Add stop condition', 'stop', type => {
      const item = make(type);
      updateDraft(() => { draft.stops.push(item); selection = item.id; });
    }));

    const shell = node('div', 'macro-editor');
    const viewport = node('div', 'macro-viewport');
    viewport.tabIndex = 0;
    viewport.setAttribute('aria-label', 'Canvas macro. Geser dengan scroll atau tombol pan.');
    const canvas = node('div', 'macro-canvas');
    let selected;
    let removeSelected;
    let role;
    let stepNumber = 0;
    function card(item, kind, remove) {
      if (item.id === selection) { selected = item; role = kind; removeSelected = remove; }
      const el = button('', null, 'macro-node');
      if (kind === 'trigger') bindNodeMenu(el, item);
      el.id = 'macro-node-' + item.id;
      el.setAttribute('aria-pressed', String(item.id === selection));
      if (errors.has(item.id)) el.classList.add('macro-invalid');
      const category = groups[kind][item.type];
      el.dataset.id = item.id;
      if (kind === 'step') {
        const port = node('span','wire-port wire-in');
        port.title = 'Tarik dari output step lain atau tarik ke sumber';
        el.append(port);
      }
      if (!item.yes && !item.body) el.append(outputPort(item));
      if (item.cut) el.dataset.cut = 'true';
      el.dataset.category = category;
      el.dataset.role = kind;
      const glyph = node('i', 'macro-node-icon');
      glyph.append(symbol(iconMap[item.type]||'plug-connected'));
      const texture=item.config.item || item.config.block;
      if (texture && /^[a-z0-9_]{1,64}$/.test(texture)) {
        const image=node('img');
        image.alt='';
        image.onload=()=>glyph.replaceChildren(image);
        image.src=BotMCTransport.url('/assets/macro-item/'+texture);
      }
      el.dataset.type=item.type;
      glyph.setAttribute('aria-hidden', 'true');
      const content = node('div', 'macro-node-copy');
      content.append(node('strong', '', item.type), node('span', '', item.cut ? 'Not connected' : describe(item) || category));
      el.title = [item.type, describe(item)].filter(Boolean).join(' · ');
      el.append(node('small', '', kind === 'trigger' ? 'Trigger' : 'Step ' + (++stepNumber)), glyph, content);
      return el;
    }
    function flow(steps, depth, start) {
      const line = node('div', 'macro-flow');
      if (start) line.append(start);
      line.append(insertion(steps, 0, depth));
      steps.forEach((item, index) => {
        const stepCard = card(item, 'step', () => steps.splice(index, 1));
        bindNodeMenu(stepCard, item, steps, index);
        line.append(stepCard);
        if (item.yes) {
          const branches = node('div', 'macro-branches');
          for (const [caption, branch] of [['Yes', item.yes], ['No', item.no]]) {
            const lane = node('div', 'macro-branch');
            lane.append(node('span', 'macro-chip', caption), flow(branch, depth + 1));
            lane.firstElementChild.append(outputPort(item,caption.toLowerCase()));
            branches.append(lane);
          }
          const join = node('span','macro-join','End if');
          join.append(outputPort(item));
          line.append(branches, join);
        }
        if (item.body) {
          const loop = node('div', 'macro-loop');
          loop.append(node('span', '', 'Badan ' + item.type), flow(item.body, depth + 1));
          loop.firstElementChild.append(outputPort(item,'body'));
          const end = node('span','macro-join','End');
          end.append(outputPort(item));
          line.append(loop, end);
        }
        line.append(insertion(steps, index + 1, depth));
      });
      return line;
    }
    canvas.append(flow(draft.steps, 0, card(draft.trigger, 'trigger')));
    const stop = draft.stops.find(item => item.id === selection);
    if (stop) { selected = stop; role = 'stop'; removeSelected = () => { draft.stops = draft.stops.filter(item => item !== stop); }; }
    viewport.append(canvas);
    shell.append(viewport);
    if (selected) {
      const inspector = node('aside', 'macro-inspector');
      inspector.setAttribute('aria-label', 'Pengaturan node');
      const heading = node('div', 'macro-inspector-head');
      heading.append(node('strong', '', 'Pengaturan ' + role), button('Tutup', () => {
        selection = null;
        redrawEditor('macro-node-' + selected.id);
      }));
      inspector.append(heading, label(role === 'trigger' ? 'Runs when' : 'Jenis', select(catalog[role], selected.type, type => {
        updateDraft(() => {
          const replacement = { ...make(type), id: selected.id };
          for (const key of Object.keys(selected)) delete selected[key];
          Object.assign(selected, replacement);
        });
      }, groups[role])));
      if (selected.yes?.length || selected.no?.length || selected.body?.length) inspector.querySelector('select').disabled = true;
      const settings=options(selected);
      if (chosenBot && !window.BotMCMacroDemo && settings.some(([key])=>key==='customName')) {
        inspector.append(inventoryPicker(selected));
      }
      for (const [key, caption, type, initial] of settings) {
        const onChange = value => {
          updateDraft(() => {
            selected.config[key] = type === 'number' && value !== '' ? Number(value) : value;
            if (key==='source' && ['Calculation','GUI price'].includes(value)) selected.config.valueType='Number';
            populate(selected);
          }, false);
          if (Array.isArray(type)) redrawEditor('macro-field-' + key);
        };
        const current = selected.config[key] ?? initial;
        const control = Array.isArray(type) ? select(type, current, onChange, key === 'check' ? groups.if : undefined) : input(type, current, onChange);
        control.id = 'macro-field-' + key;
        const field = label(caption, control);
        if (errors.get(selected.id)?.[key]) {
          control.setAttribute('aria-invalid', 'true');
          const id = control.id + '-error';
          control.setAttribute('aria-describedby', id);
          const message = node('small', 'macro-error', errors.get(selected.id)[key]);
          message.id = id;
          field.append(message);
        }
        inspector.append(field);
      }
      const hints = {
        'Place block':'Isi koordinat ruang kosong. Gunakan Hold item lebih dulu untuk memegang blok biasa. Bot menunggu perubahan blok dan stok.',
        'Hold item':'Untuk item dengan metadata, isi nama custom atau CustomModelData agar bot memilih varian yang tepat.',
        'Use inventory':'Untuk item dengan metadata, cocokkan nama custom atau CustomModelData sebelum memindahkan.',
        Drop:'Item dengan metadata dilindungi dari Drop.',
        'Drop all':'Bot melewati item dengan metadata, termasuk perlengkapan custom.',
        'Enable auto eat':'Berlaku selama sesi ini. Bot memilih makanan biasa saat jeda aman. Jika hotbar penuh, blok biasa di slot tidak aktif bisa bertukar tempat dengan makanan di tas. Gunakan trigger Join untuk mengaktifkan kembali setelah login.',
      };
      if (hints[selected.type]) inspector.append(node('p','macro-preview',hints[selected.type]));
      if (role === 'trigger') {
        if (selected.type === 'Inventory full') {
          const initial = node('input');
          initial.type = 'checkbox';
          initial.checked = selected.config.fireAlreadyFull !== false;
          initial.onchange = () => updateDraft(() => { selected.config.fireAlreadyFull = initial.checked; }, false);
          inspector.append(label('Jalankan juga jika inventory sudah penuh', initial));
        }
        const cooldown = input('number', selected.config.cooldown ?? 0, value => {
          updateDraft(() => { selected.config.cooldown = Math.max(0, Number(value) || 0); }, false);
        });
        cooldown.min = 0;
        inspector.append(label('Jeda sebelum run berikutnya (detik)', cooldown));
      }
      if (removeSelected) inspector.append(button('Hapus ' + role, () => {
        if ((selected.yes?.length || selected.no?.length || selected.body?.length) && !confirm('Hapus node beserta semua step di dalamnya?')) return;
        updateDraft(() => { removeSelected(); selection = null; });
      }));
      shell.append(inspector);
    }
    const tools = node('div', 'macro-tools');
    const undo = button('Undo', () => restore(history, redo));
    const again = button('Redo', () => restore(redo, history));
    undo.disabled = !history.length;
    again.disabled = !redo.length;
    undo.dataset.macroHistory = 'undo';
    again.dataset.macroHistory = 'redo';
    undo.title = 'Undo';
    again.title = 'Redo';
    tools.append(undo, again,button('Rapikan',()=>{
      camera=null;
      zoom=1;
      updateDraft(()=>{delete draft.positions;});
    },'layout-reset'));
    const counter = node('small', 'macro-count', count(draft.steps) + ' / 100 step');
    toolbar.insertBefore(counter, testing);
    const workspace = node('div', 'macro-workspace');
    const boundary = node('div', 'macro-boundary');
    boundary.append(stops, node('span', 'macro-stop-label', 'Stops the macro'));
    canvas.append(boundary);
    const mobile = node('div','macro-mobile');
    if (smallScreen.matches) {
      const switchView = button(phoneCanvas ? 'Daftar' : 'Canvas', () => { phoneCanvas = !phoneCanvas; camera = null; zoom = 1; render(); }, 'phone-view');
      toolbar.insertBefore(switchView,actions);
      workspace.classList.toggle('phone-canvas', phoneCanvas);
    }
    const settings = node('div','phone-settings');
    function setting(caption, control) {
      const line = node('div','phone-setting');
      line.append(node('span','phone-label',caption),control);
      settings.append(line);
    }
    if (smallScreen.matches) {
      const toggle = toolbar.querySelector('.macro-switch') || toolbar.querySelector('button[disabled]:not(.p)');
      if (toggle && !testing.contains(toggle)) {
        toggle.textContent = draft.auto ? 'On · sesuai trigger' : 'Off';
        setting('Auto',toggle);
      }
      setting('When', button(describe(draft.trigger) || draft.trigger.type, () => {
        selection = draft.trigger.id;
        redrawEditor();
      },'phone-when'));
      setting('Bots',group);
      scope.remove();
      counter.remove();
      const rename = button('✎', () => name.select(),'phone-rename');
      rename.setAttribute('aria-label','Ubah nama macro');
      identity.append(rename);
    }
    const mobileStops = node('div','mobile-stops');
    for (const stop of draft.stops) mobileStops.append(button(stop.type, () => { selection = stop.id; redrawEditor(); }));
    mobileStops.append(picker('+ Add stop condition','stop', type => {
      const entry = make(type);
      updateDraft(() => { draft.stops.push(entry); selection = entry.id; });
    }));
    setting('Stops', mobileStops);
    const heading = node('div','phone-heading');
    heading.append(node('strong','','STEPS'), node('span','',count(draft.steps) + ' / 100'));
    mobile.append(settings,heading);
    function outline(steps, depth) {
      const list = node('div','mobile-steps');
      steps.forEach((step,index) => {
        const wrapper = node('div','phone-step');
        const row = button('', null, 'phone-edit');
        bindNodeMenu(row, step, steps, index);
        const icon = canvas.querySelector('#' + CSS.escape('macro-node-' + step.id))?.querySelector('i') ||
          canvas.querySelectorAll('.macro-node')[0].querySelector('i');
        const copy = node('span','phone-copy');
        copy.append(node('strong','',step.type), node('small','',step.cut ? 'Not connected' : describe(step)));
        row.append(node('span','phone-index',index+1), icon.cloneNode(true), copy);
        const more = button('⋯',event => stepMenu(step,steps,index,event.clientX,event.clientY),'phone-more');
        more.setAttribute('aria-label','Aksi ' + step.type);
        wrapper.append(row,more);
        list.append(wrapper);
        for (const key of ['yes','no','body']) {
          if (step[key]) list.append(node('strong','',key.toUpperCase()),outline(step[key],depth+1));
        }
      });
      list.append(picker('+ Add step','step', type => {
        const entry = make(type);
        updateDraft(() => { steps.push(entry); selection = entry.id; });
      },depth));
      return list;
    }
    if (matchMedia('(max-width: 740px)').matches) mobile.append(outline(draft.steps,0));
    workspace.append(mobile,shell, tools);
    const ribbon=node('div','lobby-ribbon');
    const selectedBot=bots.find(b=>b.name===chosenBot) || bots[0];
    if(selectedBot) lobbyPreview(ribbon,selectedBot);
    panel.append(toolbar,ribbon,workspace);
    if (smallScreen.matches) panel.append(testing);
    viewport.setAttribute('aria-label', 'Seret node untuk memindahkan. Seret ruang kosong untuk pan. Ctrl + roda mouse untuk zoom.');
    requestAnimationFrame(() => {
      if (viewport.isConnected && viewport.clientWidth) bindCanvas(viewport, canvas, tools);
    });
  }

  const lastRun = new Map();
  const lastAuto = new Map();
  const logs = new Map();
  let active, chosenBot;
  let phoneCanvas = false;
  const smallScreen = matchMedia('(max-width: 740px)');
  smallScreen.addEventListener('change', () => {
    if (view === 'editor' && draft && !panel.querySelector('dialog[open]')) { camera = null; zoom = 1; render(); }
  });
  function statusOf(macro) {
    if (!window.BotMCMacroDemo) {
      const runs = serverRuns.filter(run => run.macro === macro.id);
      if (runs.some(run => run.state === 'Running')) return 'Running';
      if (runs.some(run => run.state === 'Queued')) return 'Queued';
      return runs[0]?.state || (macro.auto ? 'Menunggu trigger' : 'Auto off');
    }
    if (active?.id === macro.id) return 'Running';
    if (logs.get(macro.id)?.at(-1) === 'Stopped') return 'Stopped';
    return macro.auto ? 'Menunggu simulasi' : 'Auto off';
  }
  function matchesFilter(macro) {
    return filter === 'All' || (filter === 'Auto off' ? !macro.auto : statusOf(macro) === filter);
  }
  function autoControl(macro, editing) {

    const toggle = button('Auto', () => {
      if (editing) updateDraft(() => { macro.auto = !macro.auto; });
      else {
        if (!window.BotMCMacroDemo) { void serverAction('save',macro.id,{macro:{...macro,auto:!macro.auto}}); return; }
        const next = macros.map(m => m.id === macro.id ? {...m,auto:!m.auto} : m);
        if (!write(accountKey,next)) return notify('Penyimpanan gagal.');
        macros = next;
        render();
        notify(macro.name + (macro.auto ? ' · Auto off' : ' · Auto on'));
      }
    }, 'macro-switch');
    toggle.setAttribute('role','switch');
    toggle.setAttribute('aria-checked',String(!!macro.auto));
    toggle.title = window.BotMCMacroDemo ? 'Auto simulasi lokal' : 'Jalankan saat trigger terpenuhi';
    return toggle;
  }
  function testingChosenBot() {
    return serverRuns.some(run => run.macro === draft?.id && run.bot === chosenBot &&
      run.mode === 'Test' && ['Queued','Running'].includes(run.state));
  }
  function testControls(assigned) {
    const block = node('div','macro-test');

    if (!assigned.some(b => b.name === chosenBot)) chosenBot = assigned[0]?.name;
    const bot = assigned.find(b => b.name === chosenBot);
    const running = window.BotMCMacroDemo ? active?.id === draft.id : testingChosenBot();
    const test = button(running ? 'Stop test run' : '▷ Test on ' + (bot?.displayName || '…'), () => {
      if (!window.BotMCMacroDemo) {
        if (!running && dirty()) return notify('Simpan perubahan sebelum Test.');
        void serverAction(running ? 'stop' : 'test',draft.id,running ? {bot:chosenBot,mode:'Test'} : {bot:chosenBot,version:draft.version});
      } else if (running) active.controller.abort();
      else simulate(false);
    });
    test.disabled = !running && (!bot || !['survival','acid','fishing'].includes(bot.state) && !(bot.state==='lobby' && bot.lobbyReady) || !!active);
    test.title = test.disabled ? 'Pilih bot online atau tunggu simulasi selesai' : window.BotMCMacroDemo ? 'Simulasi versi tersimpan' : 'Jalankan versi tersimpan pada bot';
    block.append(test);
    if (assigned.length > 1) {
      const picker = selectBots(assigned, chosenBot, value => { chosenBot = value; redrawEditor(); });
      picker.setAttribute('aria-label','Bot simulasi');
      block.append(picker);
    }
    return block;
  }
  function simulationBar() {
    const bar = node('div','macro-sim');
    if (draft.trigger.type === 'Inventory full') {
      bar.append(button('Simulasikan inventory penuh', () => simulate(true)));
      if (draft.trigger.config.fireAlreadyFull !== false) bar.append(button('Sudah penuh saat mulai', () => simulate(true)));
    }
    const log = node('output','', (logs.get(draft.id) || []).join('  →  '));
    log.setAttribute('aria-live','polite');
    bar.append(log);
    return bar;
  }
  async function simulate(auto) {
    if (active) return notify('Simulasi masih berjalan.');
    const macro = macros.find(m => m.id === draft.id);
    if (!macro || dirty()) return notify('Simpan perubahan sebelum simulasi.');
    if (auto && !macro.auto) return notify('Nyalakan Auto dan simpan dahulu.');
    if (macro.steps.some(step => !['Wait','Chat'].includes(step.type)) || macro.stops.length) {
      return notify('Simulasi ini mendukung Wait dan Chat tanpa kondisi stop.');
    }
    const online = targets(macro).filter(bot => bot.state !== 'off' && (auto || bot.name === chosenBot));
    if (!online.length) return notify('Bot offline.');
    const controller = new AbortController();
    const log = [];
    active = {id:macro.id, controller};
    logs.set(macro.id,log);
    function refreshLog() {
      if (view === 'editor' && draft.id === macro.id) {
        const output = panel.querySelector('.macro-sim output');
        if (output) output.textContent = log.join('  →  ');
      }
    }
    flash = '';
    render();
    try {
      await Promise.all(online.map(async bot => {
        const key = JSON.stringify([accountKey,macro.id,bot.name]);
        const remaining = (lastAuto.get(key) || 0) + (macro.trigger.config.cooldown || 0)*1000 - Date.now();
        if (auto && remaining > 0) {
          log.push(bot.name + ' · cooldown ' + Math.ceil(remaining/1000) + ' dtk');
          return;
        }
        if (auto) lastAuto.set(key,Date.now());
        lastRun.set(macro.id,new Date().toLocaleTimeString('id-ID'));
        for (const step of macro.steps) {
          if (step.cut) { log.push('Not connected · ' + step.type); break; }
          if (controller.signal.aborted) return;
          log.push(bot.name + ' · ' + step.type + ' ' + describe(step));
          refreshLog();
          if (step.type === 'Wait') await new Promise(resolve => {
            function finish() {
              clearTimeout(timer);
              controller.signal.removeEventListener('abort',finish);
              resolve();
            }
            const timer = setTimeout(finish,step.config.seconds*1000);
            controller.signal.addEventListener('abort',finish,{once:true});
          });
        }
      }));
      if (controller.signal.aborted) log.push('Stopped');
    } finally {
      active = null;
      if (view === 'list' || draft?.id === macro.id) render();
    }
  }
  function bindNodeMenu(control, item, steps, index) {
    control.setAttribute('aria-haspopup', 'dialog');
    function show(event) {
      event.preventDefault();
      const rect = control.getBoundingClientRect();
      const keyboard = event.clientX === 0 && event.clientY === 0;
      stepMenu(item, steps, index, keyboard ? rect.left : event.clientX,
        keyboard ? rect.bottom : event.clientY);
    }
    control.addEventListener('click', show);
    control.addEventListener('contextmenu', show);
  }
  function stepMenu(item, steps, index, x, y) {
    panel.querySelector('.step-popup')?.remove();
    const menu = node('div','step-popup');
    menu.popover = 'auto';
    menu.setAttribute('role','dialog');
    menu.setAttribute('aria-label','Aksi ' + item.type);
    const shortcuts = new Map();
    function action(title, callback, symbol, shortcut) {
      const entry = button('', () => { menu.hidePopover(); callback(); });
      entry.append(node('span','action-symbol',symbol),node('span','',title));
      if (shortcut) {
        entry.append(node('kbd','',shortcut));
        shortcuts.set(shortcut,entry);
      }
      menu.append(entry);
    }
    menu.addEventListener('keydown', event => {
      const shortcut = event.key === 'Delete' ? 'Del' : (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'd' ? 'Ctrl D' : '';
      if (shortcuts.has(shortcut)) {
        event.preventDefault();
        shortcuts.get(shortcut).click();
      }
    });
    action(steps ? 'Edit step' : 'Edit trigger', () => {
      selection = item.id;
      redrawEditor();
    }, '✎');
    if (steps) {
      if (steps===draft.steps && !window.BotMCMacroDemo) action('Test mulai di sini',()=>{
        if (dirty() || !draft.version || !chosenBot) return notify('Simpan macro dan pilih bot terlebih dahulu.');
        if (confirm('Jalankan '+item.type+' dan semua langkah berikutnya pada '+chosenBot+'?')) {
          void serverAction('test',draft.id,{bot:chosenBot,version:draft.version,startAt:item.id});
        }
      },'▷');
      action('Salin rangkaian',()=>{copiedSteps=structuredClone(steps.slice(index));notify('Rangkaian disalin.');},'⧉');
      action('Duplicate step', () => {
        if (count(draft.steps) + count([item]) > 100) return notify('Maksimum 100 step.');
        const copy = structuredClone(item);
        function renew(step) {
          step.id = crypto.randomUUID();
          for (const child of [...step.yes || [], ...step.no || [], ...step.body || []]) renew(child);
        }
        renew(copy);
        updateDraft(() => { steps.splice(index + 1,0,copy); selection = copy.id; });
      },'⧉','Ctrl D');
      function connection(step, direction) {
        action((step?.cut ? 'Restore ' : 'Remove ') + direction + ' connection', () => {
          updateDraft(() => { if (step.cut) delete step.cut; else step.cut = true; });
        }, direction === 'incoming' ? '↤' : '↦');
        if (!step) {
          menu.lastElementChild.disabled = true;
          menu.lastElementChild.title = 'Tidak ada step berikutnya';
        }
      }
      connection(item,'incoming');
      connection(steps[index+1],'outgoing');
      action('Delete step', () => {
        if (count([item]) > 1 && !confirm('Hapus seluruh isi node?')) return;
        updateDraft(() => { steps.splice(index,1); selection = null; });
      },'×','Del');
    }
    panel.append(menu);
    menu.showPopover();
    menu.firstElementChild.focus({preventScroll:true});
    menu.style.left = Math.min(x,innerWidth-menu.offsetWidth-8)+'px';
    menu.style.top = Math.min(y,innerHeight-menu.offsetHeight-8)+'px';
    menu.addEventListener('toggle', () => { if (!menu.matches(':popover-open')) menu.remove(); });
  }

  let serverRuns = [], meals = [], refreshing = false, mutating = false;
  let requestVersion = 0;
  function mealText() {
    return meals.map(row=>row.bot+' · Auto eat · '+(row.status || 'Aktif')).join(' | ');
  }
  function runText() {
    const live=liveRuns.find(run=>run.macro===draft?.id && run.bot===chosenBot);
    const vars=Object.entries(live?.variables || {}).map(([key,value])=>key+' = '+value);
    const recent=serverRuns.filter(run => run.macro === draft?.id).slice(0,2)
      .map(run => [run.bot,run.mode,run.state,...run.log.filter(line=>!line.startsWith('@node:')).slice(-4)].join(' · '));
    return [...vars,...recent].join(' | ');
  }
  async function request(body) {
    const headers = {'x-requested-with':'dash'};
    const opts = body ? {method:'POST',headers:{...headers,'content-type':'application/json'},body:JSON.stringify(body)} : {headers};
    const response = await BotMCTransport.fetch('/api/member/macros',opts);
    const result = await response.json();
    if (!response.ok) throw Error(result.error || 'API macro tidak tersedia.');
    return result;
  }
  async function refreshServer() {
    if (!accountKey || panel.hidden || refreshing || panel.querySelector('dialog[open]')) return;
    refreshing = true;
    const version = ++requestVersion;
    try {
      const data = await request();
      if (version!==requestVersion || panel.querySelector('dialog[open]')) return;
      meals = data.meals || [];
      const mealLog = panel.querySelector('[data-meal-log]');
      if (mealLog && mealLog.textContent!==mealText()) mealLog.textContent=mealText();
      const changed = JSON.stringify(macros) !== JSON.stringify(data.macros);
      const oldActive = testingChosenBot();
      macros = data.macros;
      serverRuns = data.runs;
      liveRuns = data.live || [];
      highlightRun();
      lastRun.clear();
      for (const run of serverRuns) if (!lastRun.has(run.macro)) lastRun.set(run.macro,new Date(run.start).toLocaleTimeString('id-ID'));
      if (view === 'list') {
        const table = panel.querySelector('.macro-table-wrap');
        if (changed && !panel.querySelector('dialog[open]')) render();
        else if (table && !table.contains(document.activeElement) && !table.querySelector('details[open]')) {
          rows(macros.filter(item => matchesFilter(item) && item.name.toLowerCase().includes(query.trim().toLowerCase())),table);
        }
      } else {
        const nowActive = testingChosenBot();
        const old = panel.querySelector('.macro-test');
        if (old && nowActive !== oldActive) old.replaceWith(testControls(targets(draft)));
        const log = panel.querySelector('[data-run-log]');
        if (log && log.textContent !== runText()) log.textContent = runText();
      }
      if (data.problems?.length) notify('Macro dinonaktifkan karena data tersimpan tidak valid · ' + data.problems.map(row=>row.id).join(', '));
    } catch (error) {
      if (panel.querySelector('[role="status"]')) notify(error.message);
    } finally { if (version===requestVersion) refreshing = false; }
  }
  async function serverAction(action,id,extra) {
    if (mutating) return;
    mutating = true;
    try {
      const account = accountKey;
      const result = await request({action,id,...extra});
      if (account!==accountKey) return;
      refreshing=false;
      requestVersion++;
      await refreshServer();
      if (result.skipped?.length) notify('Bot dilewati karena offline, kontrol manual, atau antrean penuh · ' + result.skipped.join(', '));
      return result;
    } catch (error) { notify(error.message); }
    finally { mutating = false; }
  }
  if (!window.BotMCMacroDemo) setInterval(() => void refreshServer(),1200);

  function render() {
    panel.replaceChildren();
    panel.dataset.screen = view;
    if (view === 'editor') editor();
    else listScreen();
    if(window.BotMCMacroDemo) panel.append(node('p','macro-preview','Simulasi lokal · Pesan hanya tampil di log'));
    highlightRun();
    if (view === 'editor') {
      if (window.BotMCMacroDemo) panel.append(simulationBar());
      else {
        const log = node('output','macro-sim');
        log.dataset.runLog = '';
        log.setAttribute('aria-live','polite');
        log.textContent = runText();
        panel.append(log);
      }
    }
    if (!window.BotMCMacroDemo) {
      const mealLog=node('output','macro-sim',mealText());
      mealLog.dataset.mealLog='';
      panel.append(mealLog);
    }
    if (view === 'editor' && smallScreen.matches) panel.append(panel.querySelector('.macro-test'));
    const status = node('p', 'macro-feedback', flash);
    status.setAttribute('role', 'status');
    panel.append(status);
  }
  window.BotMCMacros = { update(data) {
    if (!data.profile?.id) return;
    const nextKey = 'botmc:macro-preview:v1:' + data.profile.id;
    const nextBots = data.bots.map(({ name, displayName, state, lobbyReady, auth, username, head, modules }) => ({ name, displayName:displayName || name, lobbyReady, auth, username, head, modules, state: state || 'status belum diketahui' }));
    const changed = JSON.stringify(nextBots) !== JSON.stringify(bots);
    bots = nextBots;
    if (nextKey !== accountKey) {
      copiedSteps=[];
      accountKey = nextKey;
      requestVersion++;
      refreshing=false;
      serverRuns=[];
      liveRuns=[];
      meals=[];
      lastRun.clear();
      macros = read(accountKey, window.BotMCMacroDemo?.macros || []);
      draft = null;
      view = 'list';
      query = '';
      filter = 'All';
      flash = '';
      const previous = read(accountKey + ':draft', null);
      if (previous?.draft) open(previous.draft, previous.baseline);
      else if (location.hash === '#canvas' && macros.length) open(macros[0]);
      else render();
      if (!window.BotMCMacroDemo) {
        if(queryParams.get('lobby')) openLobby(queryParams.get('lobby'));
        else void refreshServer();
      }
    } else if (changed && view === 'list') {
      rows(macros.filter(item => matchesFilter(item) && item.name.toLowerCase().includes(query.trim().toLowerCase())),
        panel.querySelector('.macro-table-wrap'));
    } else if (changed && !panel.contains(document.activeElement)) {
      redrawEditor();
    }
  } };
})();
