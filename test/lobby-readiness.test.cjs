'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const { Session } = require('../src/session');

function fakeBot(scenario) {
  const bot = new EventEmitter();
  bot.username = 'Fixture';
  let items = scenario === 'old-rod' ? [{ name: 'fishing_rod', count: 1 }] : [];
  bot.inventory = { items: () => items };
  bot.setQuickBarSlot = () => {};
  bot.activateItem = () => {
    if (scenario !== 'no-menu') {
      bot.emit('windowOpen', { type: 'chest', title: 'Fixture', slots: [] });
    }
  };
  bot.clickWindow = async () => {
    if (scenario === 'respawn') bot.emit('respawn');
    if (scenario === 'loadout-change') items = [{ name: 'stone', count: 1 }];
    if (scenario === 'lobby-teleport') {
      bot.emit('forcedMove');
      bot.emit('game');
    }
  };
  return bot;
}

for (const [scenario, ready] of [
  ['no-menu', false],
  ['menu-timeout', false],
  ['lobby-teleport', false],
  ['old-rod', false],
  ['loadout-change', true],
  ['respawn', true],
  ['no-lobby', true],
]) {
  test('boot: ' + scenario, async ({ mock }) => {
    mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const states = [];
    const failures = [];
    const inst = {
      cfg: {
        fishing: scenario === 'old-rod',
        lobby: { enabled: scenario !== 'no-lobby', hotbar: 4, slot: 11 },
      },
      server: { host: '127.0.0.1', port: 25565 },
      ctx: {},
      log() {},
      setState(state) {
        if (state === 'survival') assert.equal(session.booted, true);
        states.push(state);
      },
      onSessionEnd(endingSession, reason) {
        assert.equal(endingSession, session);
        failures.push(reason);
      },
    };
    const session = new Session(inst);
    session.bot = fakeBot(scenario);
    let done = false;
    const boot = session.boot().finally(() => { done = true; });
    for (let tick = 0; tick < 450 && !done; tick++) {
      mock.timers.tick(1000);
      await Promise.resolve();
    }
    assert.equal(done, true, 'boot must settle');
    await boot;
    assert.equal(session.booted, ready);
    assert.deepEqual(states, ready ? ['lobby', 'survival'] : ['lobby']);
    assert.deepEqual(failures, ready ? [] : ['Gagal memastikan perpindahan dari lobi.']);
    session.tab.stop();
  });
}
