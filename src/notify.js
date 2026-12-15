'use strict';
// Notifikasi Discord webhook / Telegram. Antrian + rate-limit + dedupe.
let C = {};
let members = {};
const q = [];
let busy = false;
const recent = new Map();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const init = (cfg, memberSettings) => { C = cfg || {}; members = memberSettings || {}; };
const waOn = () => !!(C.whatsappUrl && C.whatsappChatId);
const enabled = () => !!(C.webhookUrl || C.discordWebhook || waOn() || (C.telegramToken && C.telegramChatId));
const NUM_RE = /^\d{8,15}$/;
function mentionsFor(cat) {
  const t = C.tags || {};
  const all = [...(t['*'] || []), ...(cat ? t[cat] || [] : [])].map((x) => String(x).replace(/\D/g, '')).filter((x) => NUM_RE.test(x));
  return [...new Set(all)];
}
async function sendWhatsApp(chatId, text, extra) {
  const headers = { 'content-type': 'application/json' };
  if (C.whatsappApiKey) headers['x-api-key'] = C.whatsappApiKey;
  const response = await fetch(C.whatsappUrl.replace(/\/+$/, '') + (extra?.file?'/api/sendImage':'/api/sendText'), {
    method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(10000),
    body: JSON.stringify({ session: C.whatsappSession || 'default', chatId, ...(extra?.file?{caption:text}:{text}), ...extra }),
  });
  if (!response.ok) throw Object.assign(new Error('WAHA HTTP ' + response.status),{status:response.status});
  return response.json().catch(()=>null);
}
const waSent = []; // timestamp kirim WhatsApp (batas per jam, mengurangi risiko diblokir)
function waAllowed(ev) {
  const types = C.whatsappTypes || ['grief', 'explosion', 'bot'];
  if (ev && !types.includes(ev.type)) return false;
  const now = Date.now();
  while (waSent.length && now - waSent[0] > 3600000) waSent.shift();
  if (waSent.length >= (C.whatsappMaxPerHour || 20)) return false;
  waSent.push(now);
  return true;
}
const clean = (s) => String(s).replace(/@/g, '@\u200b').slice(0, 1800);

function push(text, key, ev) {
  if (!enabled()) return false;
  const now = Date.now();
  if (key) {
    const t = recent.get(key);
    if (t && now - t < 30000) return false;
    recent.set(key, now);
    if (recent.size > 200) for (const [k, v] of recent) if (now - v > 60000) recent.delete(k);
  }
  if (q.length >= 30) q.shift();
  q.push({ text: clean(text), key: key || null, ev: ev || null });
  drain();
  return true;
}

async function drain() {
  if (busy) return;
  busy = true;
  try {
    while (q.length) {
      await deliver(q.shift());
      await sleep(1500);
    }
  } finally {
    busy = false;
  }
}

async function deliver(item) {
  const text = item.text;
  const jobs = [];
  if (C.discordWebhook) {
    jobs.push(
      fetch(C.discordWebhook, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: text, allowed_mentions: { parse: [] } }),
        signal: AbortSignal.timeout(8000),
      }).catch((e) => console.log('[notify] discord gagal:', e.message))
    );
  }
  if (C.telegramToken && C.telegramChatId) {
    jobs.push(
      fetch(`https://api.telegram.org/bot${C.telegramToken}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: C.telegramChatId, text }),
        signal: AbortSignal.timeout(8000),
      }).catch((e) => console.log('[notify] telegram gagal:', e.message))
    );
  }
  if (waOn() && waAllowed(item.ev)) {
    // WAHA (WhatsApp HTTP API) yang berjalan di VPS yang sama
    const headers = { 'content-type': 'application/json' };
    if (C.whatsappApiKey) headers['x-api-key'] = C.whatsappApiKey;
    jobs.push(
      fetch(C.whatsappUrl.replace(/\/+$/, '') + '/api/sendText', {
        method: 'POST',
        headers,
        body: JSON.stringify((() => {
          const category = catOf(item.ev);
          const ids = mentionsFor(category).map((x) => x + '@c.us');
          if (members.enabled && category) {
            for (const member of members.accounts) {
              if (member.enabled !== false && member.tags?.includes(category)) ids.push(member.id);
            }
          }
          const men = [...new Set(ids)];
          const body = { session: C.whatsappSession || 'default', chatId: C.whatsappChatId, text };
          if (men.length) { body.text = text + '\n' + men.map((x) => '@' + x.split('@')[0]).join(' '); body.mentions = men; }
          return body;
        })()),
        signal: AbortSignal.timeout(10000),
      })
        .then((r) => { if (!r.ok) console.log('[notify] whatsapp HTTP', r.status); })
        .catch((e) => console.log('[notify] whatsapp gagal:', e.message))
    );
  }
  if (C.webhookUrl) {
    // Webhook generik (mis. n8n). Header X-Secret opsional untuk verifikasi di sisi n8n.
    const headers = { 'content-type': 'application/json' };
    if (C.webhookSecret) headers['x-secret'] = C.webhookSecret;
    jobs.push(
      fetch(C.webhookUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({ source: 'botmc', text, key: item.key, event: item.ev }),
        signal: AbortSignal.timeout(8000),
      }).catch((e) => console.log('[notify] webhook gagal:', e.message))
    );
  }
  await Promise.all(jobs);
}

function where(ev) {
  if (ev.min && ev.max) return `${ev.min.join(',')} → ${ev.max.join(',')}`;
  if (ev.x != null) return `${Math.round(ev.x)},${Math.round(ev.y)},${Math.round(ev.z)}`;
  return '?';
}

// Kategori alert (untuk tag per jenis)
function catOf(ev) {
  if (!ev) return null;
  if (ev.type === 'enter') return ev.alertKind === 'watch' ? 'watch' : ev.alertKind === 'invisible' ? 'invisible' : 'unknown';
  if (ev.type === 'invisible') return 'invisible';
  if (ev.type === 'custom_weapon') return 'custom_weapon';
  if (ev.type === 'grief' || ev.type === 'explosion') return 'grief';
  if (ev.type === 'bot') return 'bot';
  return null;
}

const top = (b) => (Array.isArray(b) ? b : []).slice(0, 5).map(([n, c]) => `${n}×${c}`).join(', ');
const KIND_TXT = {
  break: 'menghancurkan blok', explosion_damage: 'ledakan merusak blok', tnt_place: 'memasang TNT', tnt_ignite: 'menyalakan TNT',
  fire: 'menyalakan api', fluid_lava: 'menaruh LAVA', fluid_water: 'menaruh AIR',
};
const countsTxt = (c) => Object.entries(c || {}).map(([k, v]) => `${KIND_TXT[k] || k} ×${v}`).join(', ');

function describe(ev) {
  const b = `[${ev.bot || '?'}]`;
  const who = ev.actor || 'tidak diketahui';
  switch (ev.type) {
    case 'enter': {
      const pin = ev.pinned ? `\n⚔ ${ev.pinned.label}${ev.pinned.lore && ev.pinned.lore[0] ? ' — ' + ev.pinned.lore[0] : ''}` : '';
      const head = { unknown: '👀 Pemain TIDAK DIKENAL', watch: '🚨 Pemain PANTAUAN', return: '👀 Pemain muncul lagi', invisible: '🫥 Pemain INVISIBLE' }[ev.alertKind];
      if (!head) return null;
      const meta = ev.firstEver ? 'pertama kali terdeteksi' : `kunjungan ke-${ev.visits}, total ${Math.round((ev.totalSec || 0) / 60)} mnt`;
      return { key: `enter|${ev.name}`, text: `${head} ${b}\n${ev.name}${ev.invisible ? ' (invisible)' : ''} di ${where(ev)}, ${ev.dist} blok\n${meta}${pin}` };
    }
    case 'invisible':
      return { key: `inv|${ev.name}`, text: `🫥 ${b} ${ev.name} menjadi INVISIBLE di ${where(ev)}` };
    case 'custom_weapon': {
      const it = ev.item || {};
      const lore = (it.lore || []).slice(0, 2).join(' | ');
      return { key: `cw|${ev.name}|${it.label}`, text: `⚔ SENJATA CUSTOM ${b}\n${ev.name} membawa "${it.label}" (${it.base})${it.cmd != null ? ' · model ' + it.cmd : ''}${lore ? '\n' + lore : ''}\ndi ${where(ev)}` };
    }
    case 'explosion':
      return { key: `expl|${Math.round(ev.x / 8)}|${Math.round(ev.z / 8)}`, text: `💥 ${b} Ledakan (${ev.source}) di ${where(ev)} — pelaku: ${who}` };
    case 'grief': {
      if (ev.phase === 'danger') return { key: `gd|${ev.kind}|${ev.actor}`, text: `🚨 ${b} ${who} ${KIND_TXT[ev.kind] || ev.kind} di ${where(ev)}` };
      if (ev.phase === 'start') return { key: `gs|${ev.actor}`, text: `🚨 GRIEF TERDETEKSI ${b}\n${who} mulai ${KIND_TXT[ev.kind] || ev.kind} di ${where(ev)}\n(${ev.total ? ev.total.n : 1} aksi awal)` };
      if (ev.phase === 'update') {
        const w = ev.window || {};
        return { key: `gu|${ev.actor}|${Math.floor(ev.ts / 20000)}`, text: `⛏ ${b} ${who} — ${ev.secs} dtk terakhir:\n${countsTxt(w.counts)}${w.blocks && w.blocks.length ? '\nBlok: ' + top(w.blocks) : ''}\nArea ${where(w)} · total ${ev.total ? ev.total.n : '?'} aksi` };
      }
      return null;
    }
    case 'summary':
      return { key: `sum|${ev.day}`, text: ev.text };
    case 'bot':
      return { key: `bot|${ev.bot}|${ev.text}`, text: `🤖 ${b} ${ev.text}` };
    default:
      return null;
  }
}

module.exports = { sendWhatsApp, init, enabled, push, describe, catOf, mentionsFor };
