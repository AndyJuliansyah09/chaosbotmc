'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { io } = require('socket.io-client');

const base = 'http://127.0.0.1:3007';
const config = process.argv[2] || 'config.local.json';
const name = process.argv[3] || 'LocalTest';
const live = '/viewer/live/';
const stream = (cookie, bot = name) => io(base, {
  path: live + 'socket.io', query: { bot }, extraHeaders: { Cookie: cookie },
  autoConnect: false, reconnection: false, forceNew: true,
});
function waitFor(socket, event) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out: ' + event)), 10000);
    socket.once(event, (value) => { clearTimeout(timer); resolve(value); });
  });
}

(async () => {
  const publicPage = await fetch(base + live + '?bot=' + encodeURIComponent(name), { redirect: 'manual' });
  assert.equal(publicPage.status, 303);
  const password = JSON.parse(fs.readFileSync(config, 'utf8')).dashboard.password;
  const login = await fetch(base + '/api/login', { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'dash' },
    body: JSON.stringify({ password }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const page = await fetch(base + live + '?bot=' + encodeURIComponent(name), { headers: { Cookie: cookie } });
  assert.match(await page.text(), /<script src="index\.js"/);
  for (const asset of ['index.js', 'worker.js', 'blocksStates/1.20.1.json', 'textures/1.20.1.png']) {
    assert.equal((await fetch(base + live + asset, { headers: { Cookie: cookie } })).status, 200, asset);
  }

  for (const invalid of [stream(''), stream(cookie, 'missing-bot')]) {
    const rejected = waitFor(invalid, 'connect_error');
    invalid.connect();
    try { await rejected; } finally { invalid.close(); }
  }
  const socket = stream(cookie);
  const second = stream(cookie);
  try {
    const version = waitFor(socket, 'version');
    const position = waitFor(socket, 'position');
    const chunk = waitFor(socket, 'loadChunk');
    socket.connect();
    const [v, pov, column] = await Promise.all([version, position, chunk]);
    assert.match(v, /^1\./);
    assert.ok(Number.isFinite(pov.yaw) && Number.isFinite(pov.pitch));
    assert.ok(column.chunk.length > 0);
    const closed = waitFor(second, 'disconnect');
    second.connect();
    assert.equal(await closed, 'io server disconnect');
    console.log('OK: authenticated first-person camera, chunk stream, assets, and single active viewer.');
  } finally {
    socket.close();
    second.close();
  }
})().catch((error) => { console.error(error.message); process.exitCode = 1; });
