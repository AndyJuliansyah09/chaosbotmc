'use strict';

const minecraftSkinImages = new Map();
function drawMinecraftHead(canvas, url, onError) {
  if (!minecraftSkinImages.has(url)) {
    const image = new Image();
    image.referrerPolicy = 'no-referrer';
    const ready = new Promise((resolve, reject) => {
      image.onload = () => resolve(image);
      image.onerror = reject;
    });
    if (minecraftSkinImages.size >= 128) minecraftSkinImages.delete(minecraftSkinImages.keys().next().value);
    minecraftSkinImages.set(url, ready);
    image.src = url;
  }
  minecraftSkinImages.get(url).then(image => {
    const ctx = canvas.getContext('2d');
    const scale = image.width / 64;
    ctx.imageSmoothingEnabled = false;
    for (const x of [8, 40]) ctx.drawImage(image, x * scale, 8 * scale, 8 * scale, 8 * scale, 0, 0, canvas.width, canvas.height);
  }).catch(onError);
}

const mountMinimap = (() => {
  const atlas = new Image();
  atlas.src = '/assets/terrain-atlas.png';
  const tiles = new Map();
  const sessions = new Map();


  function tile(id, tint) {
    if (id == null || id < 0 || !atlas.naturalWidth) return null;
    const key = id + ':' + tint;
    if (tiles.has(key)) return tiles.get(key);
    const img = document.createElement('canvas');
    img.width = img.height = 16;
    const ctx = img.getContext('2d');
    ctx.drawImage(atlas, id % 32 * 16, Math.floor(id / 32) * 16, 16, 16, 0, 0, 16, 16);
    if (tint) {
      ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = tint;
      ctx.fillRect(0, 0, 16, 16);
    }
    tiles.set(key, img);
    return img;
  }

  return function mount(host, data, name) {
    const spans = data.terrain.size === 272 ? [272,128,64,32,16] : [33,21,11];
    const key = JSON.stringify([name, data.terrain.dimension, data.terrain.size]);
    if (!sessions.has(key)) sessions.set(key, { zoom: 0, points: [], message: '' });
    const state = sessions.get(key);
    const frame = append(host, 'div', '');
    frame.className = 'terrain-frame';
    const canvas = append(frame, 'canvas', '');
    canvas.setAttribute('role','img');
    canvas.setAttribute('aria-label','Peta medan di sekitar ' + name + ', utara di atas');
    const markers = append(frame, 'div', '');
    markers.className = 'map-markers';
    const heads = new Map();
    const addHead = (player, x, z, span, self, skin) => {
      if (x < 0 || z < 0 || x >= span || z >= span) return;
      const marker = append(markers, 'span', '');
      marker.className = 'map-head' + (self ? ' map-head-self' : '');
      marker.style.left = (100*x/span) + '%';
      marker.style.top = (100*z/span) + '%';
      marker.title = self ? player + ' (bot)' : player;
      marker.setAttribute('role', 'img');
      marker.setAttribute('aria-label', marker.title);
      marker.dataset.player = player;
      append(marker, 'small', marker.title).className = 'map-player-label';
      const fallback = append(marker, 'b', player[0]?.toUpperCase() || '?');
      fallback.setAttribute('aria-hidden', 'true');
      if (!/^[A-Za-z0-9_]{1,16}$/.test(player)) return;
      if (heads.get(player) === false) return;
      if (skin) {
        const head = append(marker, 'canvas', '');
        head.width = head.height = 32;
        drawMinecraftHead(head, skin, () => head.remove());
        return;
      }
      const img = append(marker, 'img', '');
      img.alt = '';
      img.referrerPolicy = 'no-referrer';
      img.onerror = () => { heads.set(player, false); img.remove(); };
      img.src = 'https://minotar.net/helm/' + encodeURIComponent(player) + '/32';
    };
    const compass = append(frame, 'span', '↑ N');
    compass.className = 'map-north';
    const scale = append(frame, 'span', '');
    scale.className = 'map-scale';
    const tools = append(frame, 'div', '');
    tools.className = 'map-tools';
    function control(label, glyph, action) {
      const b = append(tools, 'button', glyph);
      b.type = 'button'; b.title = label; b.setAttribute('aria-label', label); b.onclick = action;
      return b;
    }
    function zoomBy(step) {
      const next = Math.max(0, Math.min(spans.length - 1, state.zoom + step));
      if (next === state.zoom) return;
      state.zoom = next;
      paint();
    }

    const minus = control('Perkecil peta','−', () => zoomBy(-1));
    const plus = control('Perbesar peta','+', () => zoomBy(1));
    const recenter = control('Pusatkan ke bot','⌖', () => {
      viewCenter = null;
      paint();
    });
    let viewCenter = null, viewport, drag, panFrame;
    let highlightName;
    function highlight(name) {
      highlightName = name;
      for (const marker of markers.children) marker.classList.toggle('map-head-focused', marker.dataset.player === name);
    }
    frame.addEventListener('pointerdown', event => {
      if (event.button !== 0 || event.target.closest('button')) return;
      const marker = event.target.closest('.map-head');
      if (marker) highlight(marker.dataset.player);
      if (!state.zoom) return;
      event.preventDefault();
      const blocksPerPixel = viewport.span / frame.getBoundingClientRect().width;
      drag = {id:event.pointerId, x:event.clientX, y:event.clientY, blocksPerPixel, center:viewport.center};
      frame.setPointerCapture(event.pointerId);
      frame.classList.add('map-dragging');
    });
    frame.addEventListener('pointermove', event => {
      if (drag?.id !== event.pointerId) return;
      viewCenter = {
        x: drag.center.x - (event.clientX - drag.x) * drag.blocksPerPixel,
        z: drag.center.z - (event.clientY - drag.y) * drag.blocksPerPixel,
      };
      if (!panFrame) panFrame = requestAnimationFrame(() => {
        panFrame = null;
        paint();
        highlight(document.elementFromPoint(event.clientX, event.clientY)?.closest('.map-head')?.dataset.player);
      });
    });
    frame.addEventListener('lostpointercapture', () => {
      drag = null;
      frame.classList.remove('map-dragging');
    });
    frame.addEventListener('dragstart', event => event.preventDefault());

    let lastWheelZoom = -Infinity;
    frame.addEventListener('wheel', event => {
      if (event.ctrlKey || event.metaKey || !event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      event.preventDefault();
      // Coalesce rapid trackpad events so one gesture does not skip the zoom levels.
      const now = performance.now();
      if (now - lastWheelZoom < 120) return;
      lastWheelZoom = now;
      zoomBy(event.deltaY < 0 ? 1 : -1);
    }, {passive:false});
    const foot = append(host,'div','');
    foot.className = 'map-footer';
    const line = append(foot,'small','');
    line.title = 'Koordinat blok dan dimensi bot';
    const file = append(foot,'input','');
    file.type = 'file'; file.accept = '.txt'; file.hidden = true;
    const pick = append(foot,'button','Impor waypoint');
    pick.hidden = !!data.publicView;
    pick.type = 'button'; pick.title = 'Pilih berkas waypoint Xaero (.txt) untuk dimensi ini';
    pick.onclick = () => file.click();
    const msg = append(host,'small',state.message);
    msg.setAttribute('role','status');
    file.onchange = async () => {
      const source = file.files[0];
      if (!source) return;
      try {
        if (source.size > 1024*1024) throw Error('Batas ukuran berkas 1 MB.');
        const points = [];
        for (const row of (await source.text()).split(/\r?\n/)) {
          const [type, label, , rawX, , rawZ] = row.split(':');
          if (type !== 'waypoint' || !rawX?.trim() || !rawZ?.trim()) continue;
          const x = Number(rawX), z = Number(rawZ);
          if (Number.isFinite(x) && Number.isFinite(z)) points.push({label:label.slice(0,24), x, z});
        }
        if (!points.length) throw Error('Berkas ini tidak memuat waypoint Xaero.');
        state.points = points;
        state.message = points.length + ' waypoint diimpor untuk dimensi ini.';
      } catch (e) { state.message = e.message; }
      msg.textContent = state.message; file.value = ''; paint();
    };

    function paint() {
      const { x, y, z } = data.center;
      const location = 'X ' + Math.floor(x) + '   Y ' + Math.floor(y) + '   Z ' + Math.floor(z) + '   |   ' + data.terrain.dimension;
      if (line.textContent !== location) line.textContent = location;
      const {size, x0, z0, palette, textures, tints, tiles:ids, levels} = data.terrain;
      const span = spans[state.zoom];
      const side = Math.max(256, Math.min(1536, Math.round((frame.clientWidth || 440) * Math.max(2, devicePixelRatio || 1))));
      canvas.width = canvas.height = side;
      const c = canvas.getContext('2d');
      c.scale(side/span, side/span);
      c.imageSmoothingEnabled = false;
      const offset = n => Math.max(0, Math.min(size-span, Math.floor(n-span/2)));
      const focus = viewCenter || data.center;
      const dx = offset(focus.x-x0), dz = offset(focus.z-z0);
      viewport = {span, center:{x:x0+dx+span/2, z:z0+dz+span/2}};
      frame.dataset.pannable = String(span < size);
      recenter.disabled = !viewCenter;
      c.fillStyle = '#233039'; c.fillRect(0,0,span,span);
      for (let z=0; z<span; z++) for (let x=0; x<span; x++) {
        const i = (z+dz)*size + x+dx, id = ids[i];
        if (!id) continue;
        c.fillStyle = palette[id]; c.fillRect(x,z,1.01,1.01);
        const image = span <= 64 && tile(textures?.[id], tints?.[id]);
        if (image) c.drawImage(image,x,z,1.005,1.005);
        const north = i>=size && ids[i-size] ? levels[i-size] : levels[i];
        const delta = levels[i]-north;
        if (delta) {
          c.fillStyle = delta>0 ? 'rgba(255,248,211,.20)' : 'rgba(17,29,32,.32)';
          c.fillRect(x,z,1.01,1.01);
        }
      }
      const ux = x => x-x0-dx, uz = z => z-z0-dz;
      markers.replaceChildren();
      for (const player of data.players) addHead(player.name, ux(player.x), uz(player.z), span, false, player.skin);
      addHead(data.botName || name, ux(data.center.x), uz(data.center.z), span, true, data.botSkin);
      highlight(highlightName);
      canvas.setAttribute('aria-label', 'Peta ' + (data.botName || name) + ', ' + data.players.length + ' pemain terdeteksi; utara di atas');
      const unit = span/440;
      for (const p of state.points) {
        const x = ux(p.x), z = uz(p.z);
        if (x<0 || z<0 || x>=span || z>=span) continue;
        c.fillStyle = p.label ? '#ffe293' : '#9bdaef';
        c.strokeStyle = '#152524'; c.lineWidth = 2*unit;
        c.beginPath(); c.arc(x,z,4*unit,0,2*Math.PI); c.fill(); c.stroke();
        if (p.label) {
          c.font = 'bold '+(12*unit)+'px system-ui'; c.strokeText(p.label,x+7*unit,z); c.fillText(p.label,x+7*unit,z);
        }
      }
      c.translate(ux(data.center.x),uz(data.center.z)); c.rotate(-data.yaw); c.scale(unit,unit);
      c.beginPath(); c.moveTo(0,-24); c.lineTo(7,-13); c.lineTo(-7,-13); c.closePath();
      c.fillStyle = '#fffef0'; c.strokeStyle = '#182723'; c.lineWidth = 3; c.stroke(); c.fill();
      scale.textContent = span+' × '+span+' blok'; minus.disabled = !state.zoom; plus.disabled = state.zoom === spans.length-1;
    }
    paint();
    if (!atlas.complete) atlas.addEventListener('load',paint,{once:true});
    requestAnimationFrame(() => { if (canvas.isConnected) paint(); });
    return next => { data = next; paint(); };
  };
})();

function watchAreaMap(host, name, info = append(host, 'p', 'Memuat radius 8 chunk…'), endpoint = '/api/member/area-map') {
  const surface = append(host, 'div', '');
  info.setAttribute('role', 'status');
  const controller = new AbortController();
  let timer, draw, dimension;
  async function update() {
    if (!surface.isConnected || controller.signal.aborted) return;
    try {
      const response = await BotMCTransport.fetch(endpoint + '?bot=' + encodeURIComponent(name), {signal:controller.signal});
      const radar = await response.json();
      if (!response.ok) throw new Error(response.status === 401 ? 'Sesi berakhir. Silakan masuk kembali.' : radar.error);
      if (!surface.isConnected || controller.signal.aborted) return;
      const {terrain, players} = radar;
      const label = terrain.loadedChunks + '/289 chunk dimuat' +
        (radar.publicView ? '' : ' · ' + players.length + ' pemain terlihat');
      if (info.textContent !== label) info.textContent = label;
      info.title = 'Radius 8 chunk. Abu gelap menandai area tanpa data.';
      if (!draw || terrain.dimension !== dimension) {
        surface.replaceChildren();
        dimension = terrain.dimension;
        draw = mountMinimap(surface, radar, name);
      } else {
        draw(radar);
      }
    } catch (error) {
      if (!surface.isConnected || controller.signal.aborted) return;
      info.textContent = error.message || 'Peta belum tersedia.';
      surface.replaceChildren();
      draw = null;
    }
    timer = setTimeout(update, 5000);
  }
  update();
  return () => { controller.abort(); clearTimeout(timer); };
}
