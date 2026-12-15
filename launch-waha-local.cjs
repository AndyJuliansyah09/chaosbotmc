'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { whatsappSender } = require('./src/members');

if (!process.env.BOTMC_WAHA_HMAC_KEY || !process.env.WAHA_API_KEY) process.loadEnvFile(path.join(__dirname, '../../outputs/.env'));
const loginKey = process.env.BOTMC_WAHA_HMAC_KEY;
const apiKey = process.env.WAHA_API_KEY;
if (!loginKey || !apiKey) throw new Error('Kunci WAHA lokal belum tersedia.');

const settingsPath = path.join(__dirname, 'config.waha-local.json');
if (!fs.existsSync(settingsPath)) {
  const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.local.json'), 'utf8'));
  cfg.dashboard = {...cfg.dashboard, host:'127.0.0.1', port:3007, https:false, password:crypto.randomBytes(24).toString('base64url')};
  cfg.members = {...cfg.members, enabled:true, publicPort:3008, publicUrl:'http://localhost:3008', accounts:[]};
  cfg.notify = {...cfg.notify, whatsappUrl:'http://127.0.0.1:3000', whatsappApiKey:apiKey,
    whatsappSession:'default', whatsappChatId:'', webhookUrl:'', telegramChatId:'', discordWebhook:''};
  fs.writeFileSync(settingsPath, JSON.stringify(cfg, null, 2) + '\n', {flag:'wx',mode:0o600});
}
process.env.BOT_CONFIG = settingsPath;
process.env.BOTMC_LOCAL_WAHA = '1';
const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
if (settings.server.host === '127.0.0.1' && settings.server.port === 25565) require('./minecraft-fixture.cjs');
require('./index.js');

const url = new URL('ws://127.0.0.1:3000/ws');
url.search = new URLSearchParams({'x-api-key':apiKey,session:'default',events:'message'});

function connect() {
  const ws = new WebSocket(url);
  ws.addEventListener('open', () => console.log('[WAHA lokal] Terhubung. Menunggu DM dari member terdaftar.'));
  ws.addEventListener('message', async event => {
    if (typeof event.data !== 'string') return;
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    const p = message?.payload;
    if (message?.event !== 'message' || message.session !== 'default' || p?.fromMe !== false ||
        typeof p.body !== 'string' || !/^b!/i.test(p.body.trim()) || typeof p.id !== 'string') return;
    const { id, fromMe, body } = p;
    const raw = JSON.stringify({event:'message',session:'default',payload:{id,fromMe,body,...whatsappSender(p)}});
    try {
      const signature = crypto.createHmac('sha512',loginKey).update(raw).digest('hex');
      const result = await fetch('http://127.0.0.1:3007/hooks/waha',{
        method:'POST',headers:{'content-type':'application/json','x-webhook-hmac':signature},
        body:raw,signal:AbortSignal.timeout(12000),
      });
      if (!result.ok) console.error('[WAHA lokal] BotMC menolak event dengan HTTP',result.status);
    } catch (e) {
      console.error('[WAHA lokal] Event belum diteruskan:',e.message);
    }
  });
  let retry;
  const reconnect = () => {
    if (!retry) retry = setTimeout(connect, 5000);
  };
  ws.addEventListener('error', () => {
    console.error('[WAHA lokal] Koneksi WAHA terganggu.');
    if (retry) return;
    reconnect();
    if (ws.readyState === WebSocket.OPEN) ws.close();
  });
  ws.addEventListener('close', reconnect);
}
connect();
