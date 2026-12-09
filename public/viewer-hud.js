'use strict';

window.attachBotHud = (socket) => {
  const byId = id => document.getElementById(id);
  const toggle = byId('control-toggle');
  const stick = byId('control-stick');
  const look = byId('control-look');
  const bar = byId('control-hotbar');
  const mobile = matchMedia('(pointer: coarse)').matches;
  const pressed = new Set();
  const hotkeys = ['KeyW', 'KeyS', 'KeyA', 'KeyD', 'Space', 'ShiftLeft', 'ControlLeft'];
  let controlling = false;
  let selected = 0;
  let pendingSlot = null;
  let joystick = 0;
  let yaw = 0;
  let pitch = 0;
  let touchLook;
  let serverView;
  socket.on('position', data => {
    serverView = data;
    if (data.corrected && controlling) ({ yaw, pitch } = data);
  });
  socket.viewerAim = () => controlling && serverView ? { yaw, pitch } : null;

  const action = (name, value) => {
    if (controlling && socket.connected) socket.emit('control:action', name, value, name === 'primary' || name === 'use' ? [yaw, pitch] : null);
  };
  const select = index => {
    if (!controlling || panels.active()) return;
    pendingSlot = index;
  };

  const slots = Array.from({ length: 9 }, (_, i) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'hud-slot';
    const number = document.createElement('span');
    number.className = 'hud-number';
    number.textContent = i + 1;
    const icon = document.createElement('img');
    icon.alt = '';
    icon.hidden = true;
    const label = document.createElement('span');
    label.className = 'hud-item-label';
    const count = document.createElement('span');
    count.className = 'hud-count';
    const wear = document.createElement('progress');
    wear.max = 1;
    wear.hidden = true;
    button.append(number, icon, label, count, wear);
    bar.append(button);
    button.onclick = () => select(i);
    return { button, icon, label, count, wear, key: null };
  });

  function draw(data) {
    selected = Number.isInteger(data.selected) ? data.selected : 0;
    byId('control-health').textContent = 'HP ' + (data.health ?? '–');
    byId('control-food').textContent = 'Lapar ' + (data.food ?? '–');
    byId('control-item').textContent = data.items[selected]?.title || '';
    slots.forEach(({ button, icon, label, count, wear }, i) => {
      const item = data.items[i];
      button.setAttribute('aria-pressed', String(i === selected));
      button.setAttribute('aria-label', 'Slot ' + (i + 1) + (item ? ', ' + item.title : ', kosong'));
      button.title = item?.title || '';
      count.textContent = item?.count > 1 ? item.count : '';
      wear.hidden = item?.wear == null || item.wear >= 1;
      if (!wear.hidden) wear.value = item.wear;
      const key = item ? item.icon || item.title : null;
      if (slots[i].key === key) return;
      slots[i].key = key;
      icon.hidden = true;
      label.textContent = item?.title?.slice(0, 3) || '';
      icon.removeAttribute('src');
      if (!item?.icon) return;
      icon.onload = () => { icon.hidden = false; label.textContent = ''; };
      icon.src = item.icon;
    });
  }

  function updateControl(on) {
    controlling = on;
    document.body.classList.toggle('is-controlling', on);
    toggle.textContent = on ? 'Lepas kontrol' : 'Ambil kontrol';
    toggle.disabled = !socket.connected;
    if (on) {
      yaw = serverView?.yaw ?? 0;
      pitch = serverView?.pitch ?? 0;
      toggle.blur();
      return;
    }
    pressed.clear();
    joystick = yaw = pitch = 0;
    pendingSlot = null;
    touchLook = null;
    stick.style.setProperty('--x', '0px');
    stick.style.setProperty('--y', '0px');
    if (document.pointerLockElement) document.exitPointerLock();
  }

  function release() {
    socket.emit('control:release');
    updateControl(false);
  }

  toggle.onclick = () => {
    if (controlling) return release();
    socket.emit('control:take');
  };
  socket.on('connect', () => { toggle.disabled = false; });
  socket.on('disconnect', () => updateControl(false));
  socket.on('control:state', state => updateControl(state === 'on'));
  socket.on('control:hud', draw);

  const panels = window.attachViewerPanels(socket, () => {
    pressed.clear();
    joystick = 0;
    touchLook = null;
    action('primary-up');
    action('use-up');
    if (document.pointerLockElement) document.exitPointerLock();
  });
  document.addEventListener('keydown', event => {
    if (panels.active() || event.defaultPrevented || event.target.matches?.('input, textarea, button, select')) return;
    if (event.code === 'Escape' && controlling) return release();
    if (!controlling || event.metaKey || event.altKey) return;
    if (/^(Digit|Numpad)[1-9]$/.test(event.code)) {
      event.preventDefault();
      select(Number(event.code.at(-1)) - 1);
    }
    if (!hotkeys.includes(event.code)) return;
    event.preventDefault();
    pressed.add(event.code);
  });
  document.addEventListener('keyup', event => pressed.delete(event.code));
  window.addEventListener('blur', () => { if (controlling) release(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden && controlling) release(); });
  let hadLock = false;
  let ignoreMouse = false;
  let freeAim = !look.requestPointerLock;
  document.addEventListener('pointerlockerror', () => { if (controlling) freeAim = true; });
  document.addEventListener('pointerlockchange', () => {
    const locked = document.pointerLockElement === look;
    if (locked) ignoreMouse = true;
    if (hadLock && !locked && controlling && !panels.active()) release();
    hadLock = locked;
  });

  function aim(dx, dy) {
    const turn = yaw - dx * .0026;
    yaw = Math.atan2(Math.sin(turn), Math.cos(turn));
    pitch = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, pitch - dy * .0026));
  }

  look.addEventListener('pointerdown', event => {
    if (!controlling || panels.active()) return;
    if (!mobile && !freeAim && !document.pointerLockElement) {
      try { look.requestPointerLock()?.catch?.(() => { freeAim = true; }); }
      catch { freeAim = true; }
      return;
    }
    if (mobile) {
      if (touchLook) return;
      look.setPointerCapture(event.pointerId);
      touchLook = { id: event.pointerId, x: event.clientX, y: event.clientY };
    }
    else if (event.button === 0) action('primary');
    else if (event.button === 2) action('use');
  });
  look.addEventListener('pointermove', event => {
    if (!controlling || panels.active()) return;
    if (mobile && touchLook?.id === event.pointerId) {
      aim(event.clientX - touchLook.x, event.clientY - touchLook.y);
      touchLook.x = event.clientX;
      touchLook.y = event.clientY;
    } else if (!mobile && (freeAim || document.pointerLockElement === look)) {
      if (ignoreMouse) { ignoreMouse = false; return; }
      aim(event.movementX, event.movementY);
    }
  });
  look.addEventListener('lostpointercapture', event => {
    if (touchLook?.id === event.pointerId) touchLook = null;
  });
  window.addEventListener('pointerup', event => {
    if (!controlling || (!freeAim && document.pointerLockElement !== look)) return;
    if (event.button === 0) action('primary-up');
    else if (event.button === 2) action('use-up');
  });
  look.oncontextmenu = event => event.preventDefault();
  look.addEventListener('wheel', event => {
    if (!controlling) return;
    event.preventDefault();
    select(((pendingSlot ?? selected) + Math.sign(event.deltaY) + 9) % 9);
  }, { passive: false });

  function moveStick(event) {
    const rect = stick.getBoundingClientRect();
    const x = event.clientX - rect.left - rect.width / 2;
    const y = event.clientY - rect.top - rect.height / 2;
    const scale = Math.max(1, Math.hypot(x, y) / 30);
    stick.style.setProperty('--x', x / scale + 'px');
    stick.style.setProperty('--y', y / scale + 'px');
    joystick = (y < -10 ? 1 : 0) | (y > 10 ? 2 : 0) | (x < -10 ? 4 : 0) | (x > 10 ? 8 : 0);
  }
  stick.onpointerdown = event => { stick.setPointerCapture(event.pointerId); moveStick(event); };
  stick.onpointermove = event => { if (stick.hasPointerCapture(event.pointerId)) moveStick(event); };
  stick.onlostpointercapture = () => {
    joystick = 0;
    stick.style.setProperty('--x', '0px');
    stick.style.setProperty('--y', '0px');
  };

  document.querySelectorAll('[data-hud-action]').forEach(button => {
    const key = button.dataset.hudAction;
    button.onpointerdown = event => {
      event.preventDefault();
      button.setPointerCapture(event.pointerId);
      if (panels.active()) return;
      if (hotkeys.includes(key)) pressed.add(key);
      else action(key);
    };
    button.onlostpointercapture = () => {
      if (hotkeys.includes(key)) pressed.delete(key);
      else action(key + '-up');
    };
  });

  setInterval(() => {
    if (!controlling || !socket.connected) return;
    const mask = hotkeys.reduce((sum, key, i) => pressed.has(key) ? sum | (1 << i) : sum, joystick);
    socket.volatile.emit('control:frame', [panels.active() ? 0 : mask, yaw, pitch, true]);
    if (pendingSlot !== null) {
      action('slot', pendingSlot);
      pendingSlot = null;
    }
  }, 32);
};
