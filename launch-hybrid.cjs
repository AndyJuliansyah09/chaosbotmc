'use strict';

const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const env = {
  ...process.env,
  BOTMC_BACKEND_TOKEN: randomBytes(32).toString('hex'),
  BOTMC_SESSION_DB: process.env.BOTMC_SESSION_DB || path.join(__dirname, 'data', 'web-sessions.sqlite'),
  BOTMC_LOG_DIR: path.join(__dirname, 'data', 'logs'),
};
const binary = env.BOTMC_BACKEND_BIN || path.join(__dirname, 'backend', 'target', 'release',
  process.platform === 'win32' ? 'botmc-backend.exe' : 'botmc-backend');
let backend;
let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  backend?.kill();
  process.exit(code);
}
async function run() {
  if (process.argv.includes('--waha-local')) process.env.BOT_CONFIG = path.join(__dirname, 'config.waha-local.json');
  const cfg = require('./src/config').load();
  const host = cfg.dashboard.host === '::1' ? '[::1]' : '127.0.0.1';
  env.BOTMC_ADMIN_LISTEN = host + ':' + cfg.dashboard.port;
  env.BOTMC_ADMIN_IPS = JSON.stringify(cfg.dashboard.allowIps || []);
  env.BOTMC_ADMIN_WORKER = '3018';
  if (cfg.members.enabled && cfg.members.publicPort) {
    env.BOTMC_MEMBER_LISTEN = '127.0.0.1:' + cfg.members.publicPort;
    env.BOTMC_MEMBER_WORKER = '3019';
  }
  env.BOTMC_PARENT_PIPE = '1';
  backend = spawn(binary, [], { cwd: __dirname, env, stdio: ['pipe', 'inherit', 'inherit'], windowsHide: true });
  backend.once('error', error => { console.error(error.message); stop(1); });
  backend.once('exit', () => stop(1));
  for (let i = 0; i < 100 && !stopping; i++) {
    const response = await fetch('http://127.0.0.1:3017/ready', {
        headers: { 'x-botmc-token': env.BOTMC_BACKEND_TOKEN }, signal: AbortSignal.timeout(500),
      }).catch(() => null);
      if (response?.status === 204) {
        Object.assign(process.env, { BOTMC_BACKEND_TOKEN: env.BOTMC_BACKEND_TOKEN, BOTMC_SESSION_DB: env.BOTMC_SESSION_DB, BOTMC_ADMIN_WORKER: env.BOTMC_ADMIN_WORKER });
        if (env.BOTMC_MEMBER_WORKER) process.env.BOTMC_MEMBER_WORKER = env.BOTMC_MEMBER_WORKER;
        require(process.argv.includes('--waha-local') ? './launch-waha-local.cjs' : './index.js');
        return;
      }
    await delay(100);
  }
  if (!stopping) throw new Error('Backend BotMC belum siap.');
}
process.once('exit', () => backend?.kill());

run().catch(error => { console.error(error.message); stop(1); });
