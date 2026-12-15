'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const { createServer } = require('node:net');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { mkdtempSync, rmSync } = require('node:fs');
const { startWeb } = require('../src/web');
const frontend = 'https://panel.botmc.test';
const backend = 'https://api.botmc.test';

async function fixture(t) {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const dir = mkdtempSync(join(tmpdir(), 'botmc-split-'));
  const me = {id:'tester', menu:'alt', revision:0};
  const members = {
    settings: {enabled:true, publicUrl:frontend, backendUrl:backend, publicPort:port, maxBots:10, maxPerMember:10},
    setOnlinePlayers() {},
    account: id => id === me.id ? me : null,
    list: () => [],
    redeem: token => token === 'test-token' ? me : null
  };
  const server = startWeb({
    cfg: {dashboard: {host:'127.0.0.1', port:0, password:'fixture'}},
    manager: {list:[], get(){}}, members, hub:new EventEmitter(), store:{setDisasterWhitelist(){}}, macroFile:join(dir, 'macros.sqlite')
  });
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    rmSync(dir, {recursive:true, force:true});
  });
  await once(server, 'listening');
  return (path, options) => fetch('http://127.0.0.1:' + port + path, {redirect:'manual', ...options});
}

test('split frontend grants CORS only to its configured site and keeps viewer session on the VPS', async t => {
  const request = await fixture(t);
  const check = (origin, path, method = 'POST') => request(path, {
    method:'OPTIONS', headers:{origin, 'access-control-request-method':method}
  });
  const preflight = await check(frontend, '/api/member-login');
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-credentials'), 'true');
  assert.equal(preflight.headers.get('access-control-allow-origin'), frontend);
  assert.equal((await check('https://other.test', '/api/member-login')).status, 403);
  assert.equal((await check(frontend, '/api/login')).status, 403);
  const signin = origin => request('/api/member-login', {
    method:'POST', headers:{origin, 'content-type':'application/json', 'x-requested-with':'dash'},
    body:JSON.stringify({token:'test-token'})
  });
  assert.equal((await signin('https://other.test')).status, 403);
  const login = await signin(frontend);
  assert.equal(login.status, 200);
  assert.match(login.headers.get('set-cookie'), /HttpOnly; SameSite=Strict;.*Secure/);
  assert.equal(login.headers.get('access-control-allow-origin'), frontend);
  assert.equal(login.headers.get('cache-control'), 'no-store');
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const status = await request('/api/member/status?view=bots', {headers:{origin:frontend,cookie}});
  assert.equal(status.status, 200);
  assert.equal((await status.json()).profile.id, 'tester');
  const unauthorized = await request('/api/member/status', {headers:{origin:frontend}});
  assert.equal(unauthorized.status, 401);
  assert.equal(unauthorized.headers.get('access-control-allow-origin'), frontend);
  assert.equal((await request('/viewer')).headers.get('location'), frontend + '/bot-login');
  const viewer = await request('/viewer', {headers:{cookie}});
  assert.equal(viewer.status, 200);
  assert.ok((await viewer.text()).includes(frontend + '/member?view=bots'));
  const handshake = '/viewer/live/socket.io/?EIO=4&transport=polling';
  const allowed = await request(handshake, {headers:{cookie,origin:backend}});
  assert.equal(allowed.status, 200);
  const packet = await allowed.text();
  assert.match(packet, /^0\{/);
  const {sid} = JSON.parse(packet.slice(1));
  await request(handshake + '&sid=' + encodeURIComponent(sid), {
    method:'POST', headers:{cookie,origin:backend,'content-type':'text/plain'}, body:'1'
  });
  assert.equal((await request(handshake,{headers:{cookie,origin:'https://other.test'}})).status, 403);
  const logout = await request('/api/logout', {
    method:'POST', headers:{cookie,origin:frontend,'x-requested-with':'dash'}
  });
  assert.equal(logout.status, 200);
  assert.equal((await request('/api/member/status',{headers:{origin:frontend,cookie}})).status, 401);
});
