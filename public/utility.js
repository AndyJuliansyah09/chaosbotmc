'use strict';
window.setupUtility = function (api) {
  const root = document.getElementById('flightTools'),
    death = document.getElementById('deathNotifyPanel');
  const url = '/api/member/utility';
  let mode = '',
    tab = 'Peta',
    page = 1,
    world = '',
    zoom = 1,
    pan = [0, 0],
    serial = 0,
    busy = false,
    last;
  const draw = (el, tag, value = '', cls = '') => {
    const child = document.createElement(tag);
    child.className = cls;
    child.textContent = value;
    el.append(child);
    return child;
  };
  const btn = (el, label, fn, cls = '') => {
    const b = draw(el, 'button', label, cls);
    b.type = 'button';
    b.onclick = fn;
    return b;
  };
  const row = (el, ...cells) => {
    const r = draw(el, 'div', '', 'flight-row');
    cells.forEach((c) => draw(r, 'span', c));
    return r;
  };
  const when = (ts) =>
    new Date(ts).toLocaleString('id-ID', {
      timeZone: 'Asia/Jakarta',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }) + ' WIB';
  const xyz = (p) => (p ? [p.x, p.y, p.z].map(Math.floor).join(' / ') : '—');
  const notice = draw(root, 'p', '', 'flight-feedback');
  notice.setAttribute('role', 'status');
  const nav = draw(root, 'div', '', 'flight-nav'),
    form = draw(root, 'div'),
    results = draw(root, 'div');
  async function refresh() {
    if (root.hidden || !root.getClientRects().length || busy) return;
    const id = ++serial;
    try {
      const data = await api(url + '?page=' + page + (mode === 'ely' && tab === 'Peta' ? '&map' : ''));
      if (serial !== id || busy) return;
      last = data;
      if (!form.childElementCount) controls(data);
      render(data);
    } catch (e) {
      notice.textContent = e.message;
    }
  }
  async function send(body) {
    if (busy) return;
    serial++;
    busy = true;
    try {
      const result = await api(url, body);
      notice.textContent = result.message;
      if (body.action === 'enroll') form.replaceChildren();
    } catch (e) {
      notice.textContent = e.message;
    } finally {
      busy = false;
      await refresh();
    }
  }
  const command = (command) => send({ action: 'command', command });
  function controls({ ely }) {
    const bar = draw(form, 'div', '', 'flight-bar');
    function input(label, value = '', type = 'text') {
      const field = draw(bar, 'label', label);
      const i = draw(field, 'input');
      i.type = type;
      i.value = value;
      return i;
    }
    function select(label, options) {
      const i = draw(draw(bar, 'label', label), 'select');
      for (const [value, name] of options) draw(i, 'option', name).value = value;
      return i;
    }
    if (mode === 'presence' || (mode === 'ely' && tab === 'Target')) {
      const i = input('Nama pemain');
      i.maxLength = 17;
      const add = () => {
        if (!/^\.?[a-zA-Z0-9_]{1,16}$/.test(i.value.trim())) {
          notice.textContent = 'Periksa nama pemain.';
          return;
        }
        if (mode === 'presence') send({ action: 'subscribe', player: i.value.trim(), on: true });
        else command('target ' + i.value.trim());
        i.value = '';
      };
      btn(bar, mode === 'presence' ? 'Pantau masuk & keluar' : 'Tambah target', add, 'primary');
      i.onkeydown = (e) => {
        if (e.key === 'Enter') add();
      };
    }
    if (mode !== 'ely') return;
    const bots = () => select('ElyBot', [['', 'Semua bot'], ...ely.bots.map((i) => [i.name, i.name])]);
    if (tab === 'Peta') {
      const i = bots();
      for (const [label, cmd] of [
        ['Mulai', 'start'],
        ['Jeda', 'pause'],
        ['Lanjut', 'resume'],
        ['Safe Stop', 'stop'],
      ])
        btn(
          bar,
          label,
          () => command(cmd + ' ' + i.value),
          cmd === 'start' ? 'primary' : cmd === 'stop' ? 'halt' : '',
        );
    }
    if (tab === 'Riwayat') {
      btn(bar, '← Sebelumnya', () => {
        page = Math.max(1, page - 1);
        refresh();
      });
      btn(bar, 'Berikutnya →', () => {
        if (last.ely.history.length === 10) {
          page++;
          refresh();
        }
      });
    }
    if (tab === 'Pengaturan') {
      const area = ely.config.area.map((n, k) =>
        input(['X min', 'Z min', 'X maks', 'Z maks'][k], n, 'number'),
      );
      btn(bar, 'Simpan area', () => command('area ' + area.map((x) => x.value).join(' ')));
      const i = bots(),
        y = input('Ketinggian Y', ely.config.altitude, 'number');
      btn(bar, 'Simpan Y', () => command('altitude ' + y.value + ' ' + i.value));
      const w = select('World', [
        ['survival', 'Survival'],
        ['resource', 'Resource'],
        ['both', 'Keduanya'],
      ]);
      w.value = ely.config.world;
      btn(bar, 'Simpan world', () => command('world ' + w.value + ' ' + i.value));
      for (const [label, cmd] of [
        ['Standby', 'standby'],
        ['Isi ulang', 'refill'],
        ['Lepas orbit', 'orbit stop'],
      ])
        btn(bar, label, () => command(cmd + ' ' + i.value));
      btn(bar, 'Ubah Auto Standby', () => command('auto ' + (last.ely.config.auto ? 'off' : 'on')));
      const p = input('Allowlist TPA');
      for (const action of ['add', 'remove'])
        btn(bar, action === 'add' ? 'Izinkan' : 'Cabut', () => {
          if (/^\.?\w{1,16}$/.test(p.value)) command('tpa ' + action + ' ' + p.value + ' ' + i.value);
        });
      for (const action of ['air on', 'air off', 'off'])
        btn(bar, 'TPA ' + action, () => command('tpa ' + action + ' ' + i.value));
    }
  }
  function map(ely) {
    const data = ely.worlds[world],
      wrapper = draw(results, 'div', '', 'flight-map');
    const canvas = draw(wrapper, 'canvas');
    canvas.width = canvas.height = 640;
    canvas.setAttribute('aria-label', 'Cakupan patroli ' + world + ', arah utara di atas');
    const ctx = canvas.getContext('2d');
    const [x, z, X, Z] = ely.config.area;
    const bots = ely.bots.filter((b) => b.world === world && b.position);
    function paint() {
      ctx.resetTransform();
      ctx.fillStyle = '#0b1927';
      ctx.fillRect(0, 0, 640, 640);
      ctx.translate(320 + pan[0], 320 + pan[1]);
      ctx.scale(zoom, zoom);
      ctx.translate(-320, -320);
      for (let j = 0; j < 4096; j++) {
        const n = data.grid?.[j] || 0;
        ctx.fillStyle = n === 100 ? '#47d6af' : n ? '#307f79' : '#1e3549';
        ctx.fillRect((j % 64) * 10, Math.floor(j / 64) * 10, 9.4, 9.4);
      }
      const xy = (p) => [((p.x - x) / (X - x)) * 640, ((p.z - z) / (Z - z)) * 640];
      const columns = Math.floor(X / 16) - Math.floor(x / 16) + 1;
      ctx.save();
      ctx.setLineDash([6 / zoom, 5 / zoom]);
      ctx.lineWidth = 1.5 / zoom;
      ctx.strokeStyle = '#cef4ef';
      for (const b of bots) {
        if (!b.route?.left || b.destination !== world) continue;
        const edge = (b.route.left * 640) / columns;
        ctx.beginPath();
        ctx.moveTo(edge, 0);
        ctx.lineTo(edge, 640);
        ctx.stroke();
      }
      ctx.restore();
      for (const b of bots) {
        const [cx, cy] = xy(b.position);
        if (b.goal) {
          ctx.strokeStyle = '#ffdf83';
          ctx.lineWidth = 1.5 / zoom;
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(...xy(b.goal));
          ctx.stroke();
        }
        ctx.fillStyle = '#ffdd7a';
        ctx.beginPath();
        ctx.arc(cx, cy, 7 / zoom, 0, Math.PI * 2);
        ctx.fill();
        ctx.font = 'bold ' + 17 / zoom + 'px system-ui';
        ctx.strokeStyle = '#081420';
        ctx.lineWidth = 4 / zoom;
        ctx.strokeText(b.name, cx + 10 / zoom, cy);
        ctx.fillText(b.name, cx + 10 / zoom, cy);
        if (b.focus) {
          const [tx, tz] = xy(b.focus);
          ctx.fillStyle = '#ff7676';
          ctx.fillRect(tx - 5, tz - 5, 10, 10);
        }
      }
    }
    let drag;
    canvas.onpointerdown = (e) => {
      canvas.setPointerCapture(e.pointerId);
      drag = [e.clientX, e.clientY, ...pan];
    };
    canvas.onpointermove = (e) => {
      if (!drag) return;
      pan = [
        drag[2] + ((e.clientX - drag[0]) * 640) / canvas.clientWidth,
        drag[3] + ((e.clientY - drag[1]) * 640) / canvas.clientHeight,
      ];
      paint();
    };
    canvas.onlostpointercapture = () => {
      drag = null;
    };
    const rail = draw(wrapper, 'div');
    for (const [label, factor] of [
      ['+', 2],
      ['−', 0.5],
      ['1×', 0],
    ])
      btn(rail, label, () => {
        zoom = factor ? Math.min(8, Math.max(1, zoom * factor)) : 1;
        if (zoom === 1) pan = [0, 0];
        paint();
      });
    draw(
      rail,
      'p',
      'Hijau · diperiksa\nBiru · belum lengkap\nKuning · rute bot\nMerah · target\nGaris putus · batas tugas',
    );
    draw(rail, 'p', 'X ' + x + ' … ' + X + '\nZ ' + z + ' … ' + Z);
    paint();
  }
  function render({ panel, ely }) {
    results.replaceChildren();
    if (mode === 'presence') {
      draw(results, 'h3', 'Langganan saya');
      if (!panel.selected.length) draw(results, 'p', 'Belum ada pemain yang dipantau.');
      for (const s of panel.selected)
        btn(row(results, s.player, s.state, s.last ? 'Sejak ' + when(s.last.since) : '—'), 'Hapus', () =>
          send({ action: 'subscribe', player: s.player, on: false }),
        );
    }
    if (mode === 'delivery') {
      draw(
        results,
        'h3',
        panel.configured ? 'Grup tersimpan · 24 jam terakhir' : 'Grup tujuan belum disetel',
      );
      for (const e of panel.delivery)
        row(
          results,
          {
            pending: 'Antrean',
            accepted: 'Diterima WAHA',
            ack: 'Konfirmasi WA',
            failed: 'Gagal',
            cancelled: 'Dibatalkan',
          }[e.state],
          e.n,
        );
      for (const e of panel.failures) row(results, when(e.ts), e.error);
    }
    if (mode !== 'ely') {
      draw(results, 'h3', 'Aktivitas langganan');
      for (const e of panel.recent) row(results, e.player, e.kind, when(e.ts));
      return;
    }
    if (tab === 'Peta') {
      if (!ely.worlds[world]) world = Object.keys(ely.worlds)[0];
      const tabs = draw(results, 'div', '', 'flight-nav');
      for (const w of Object.keys(ely.worlds))
        btn(
          tabs,
          w,
          () => {
            world = w;
            zoom = 1;
            pan = [0, 0];
            render(last);
          },
          w === world ? 'selected' : '',
        );
      const r = ely.worlds[world];
      draw(
        results,
        'h3',
        r.percent +
          '% · ' +
          r.scanned.toLocaleString('id-ID') +
          ' / ' +
          r.total.toLocaleString('id-ID') +
          ' chunk',
      );
      draw(
        results,
        'p',
        'Putaran ' +
          r.cycle +
          ' · ' +
          ely.targets.filter((t) => t.state === 'online').length +
          ' target online' +
          (r.eta ? ' · sekitar ' + Math.ceil(r.eta / 60) + ' menit lagi' : ''),
      );
      if (ely.waiting)
        draw(results, 'p', 'Semua target offline atau daftar kosong. Patroli menunggu target online.');
      map(ely);
    }
    if (tab === 'Peta' || tab === 'Pengaturan') {
      draw(results, 'h3', 'Armada · Auto Standby ' + (ely.config.auto ? 'aktif' : 'mati'));
      if (!ely.bots.length) draw(results, 'p', 'Pilih bot permanen di Pengaturan untuk memulai.');
      for (const b of ely.bots) {
        row(results, b.name, b.phase, b.world, xyz(b.position));
        draw(
          results,
          'small',
          'Y ' +
            b.altitude +
            ' · ' +
            b.view +
            ' chunk · cakupan ' +
            b.radius +
            (b.supply
              ? ' · ' +
                b.supply.rockets +
                ' roket · Elytra ' +
                b.supply.wings +
                '% · ' +
                b.supply.spare +
                ' cadangan'
              : '') +
            (b.route ? ' · Jalur ' + b.route.lane + '/' + b.route.total : '') +
            (b.focus ? ' · Mengikuti ' + b.focus.player : '') +
            (b.reason ? ' · ' + b.reason : ''),
        );
        if (tab === 'Pengaturan')
          draw(
            results,
            'p',
            'TPA ' +
              (b.tpa ? 'aktif' : 'mati') +
              ' · udara ' +
              (b.air ? 'aktif' : 'mati') +
              ' · ' +
              b.allow.join(', '),
          );
      }
    }
    if (tab === 'Pengaturan') {
      if (ely.checks?.length)
        draw(results, 'p', 'Konfigurasi server yang belum tersedia · ' + ely.checks.join(', '));
      draw(results, 'h3', 'Bot milik saya');
      draw(
        results,
        'p',
        'Putuskan koneksi setelah mendarat sebelum berganti mode. Anggota lain bisa mengendalikan patroli dan melihat koordinat ElyBot bersama.',
      );
      for (const i of ely.accounts)
        btn(
          row(results, i.name, i.connected ? 'Terhubung' : 'Terputus'),
          i.ely ? 'Lepas ElyBot' : 'Jadikan ElyBot',
          () => send({ action: 'enroll', name: i.name, on: !i.ely }),
        ).disabled = i.connected;
    }
    if (tab === 'Target') {
      if (!ely.targets.length) draw(results, 'p', 'Belum ada target bersama.');
      for (const t of ely.targets) {
        const r = row(results, t.player, t.state);
        if (t.mine) btn(r, 'Hapus', () => command('target remove ' + t.player));
      }
    }
    if (tab === 'Radar' || tab === 'Riwayat') {
      draw(results, 'h3', tab === 'Radar' ? 'Terlihat sekarang' : 'Terakhir terlihat · Halaman ' + page);
      const rows = tab === 'Radar' ? ely.bots.flatMap((b) => b.seen) : ely.history;
      if (!rows.length) draw(results, 'p', 'Belum ada pemain terlihat.');
      for (const r of rows) row(results, r.player, r.world + ' · ' + r.bot, xyz(r), when(r.ts));
    }
    if (tab === 'Log') for (const e of ely.logs) row(results, when(e.ts), e.action);
  }
  function show(tool) {
    mode = tool;
    root.hidden = false;
    death.hidden = true;
    serial++;
    page = 1;
    document.getElementById('deathNotifyOpen').setAttribute('aria-expanded', 'false');
    notice.textContent = '';
    nav.replaceChildren();
    form.replaceChildren();
    results.replaceChildren();
    if (tool === 'ely')
      for (const t of ['Peta', 'Target', 'Radar', 'Riwayat', 'Pengaturan', 'Log'])
        btn(
          nav,
          t,
          () => {
            tab = t;
            show('ely');
          },
          tab === t ? 'selected' : '',
        );
    refresh();
  }
  document.querySelectorAll('[data-tool]').forEach((b) => {
    b.onclick = () => show(b.dataset.tool);
  });
  document.getElementById('deathNotifyOpen').addEventListener('click', () => {
    root.hidden = true;
    serial++;
  });
  setInterval(() => {
    if (!document.hidden) refresh();
  }, 5000);
};
