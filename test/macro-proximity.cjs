'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {setTimeout:sleep} = require('node:timers/promises');
const {mkdtempSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {Vec3} = require('vec3');
process.env.MACRO_LAB_PORT = '0';
process.env.MACRO_LAB_DB = join(mkdtempSync(join(tmpdir(),'botmc-proximity-')),'test.sqlite');
const {startLab} = require('./macro-lab.cjs');

const node = (id,type,config={}) => ({id,type,config});
const wait = node('wait','Wait',{seconds:8});
const forbidden = node('command','Chat',{text:'/should-not-run'});

test('player and mob departures and nearby blocks through real Minecraft packets',async ()=>{
  const lab = await startLab();
  try {
    const client = () => lab.instance.session.bot;
    async function api(body) {
      const result = await lab.api(body);
      assert.equal(result.status,200,JSON.stringify(result));
      return result;
    }
    async function until(get,label) {
      for (let i=0;i<135;i++) {
        const value = await get();
        if (value) return value;
        await sleep(30);
      }
      assert.fail(label+' · '+JSON.stringify((await api()).runs.slice(0,6)));
    }
    const rows = async id => (await api()).runs.filter(r=>r.macro===id);
    const state = (id,wanted) => until(async()=> (await rows(id)).find(r=>r.state===wanted),id+' '+wanted);
    const make = (id,trigger,opts={})=>({
      id,name:id,auto:true,assignment:{mode:'allAccessible',bots:[]},trigger,stops:[],steps:[],...opts,
    });
    const save = (id,type,config,opts) => api({id,action:'save',macro:make(id,node('trigger',type,config),opts)});
    const remove = id => api({id,action:'delete'});
    const stop = id => api({id,action:'stop'});
    const testRun = id => api({id,action:'test',bot:'BotMC-Lokal'});
    const setupStop = async (id,type,config) => {
      await save(id,'Join',{}, {auto:false,steps:[wait,forbidden],stops:[node('stop',type,config)]});
      await testRun(id);
    };
    const stoppedBy = async (id,type) => assert.equal((await state(id,'Stopped')).log.at(-1),'Kondisi stop · '+type);
    async function move(id,x,z) {
      lab.events.moveEntity(id,x,z);
      await until(()=>client().entities[id]?.position.x===x,'entity movement');
    }
    async function despawn(id) {
      lab.events.removeEntity(id);
      await until(()=>!client().entities[id],'entity despawn');
    }
    async function block(method,name) {
      lab.events[method]();
      await until(()=>client().blockAt(new Vec3(0,64,2))?.name===name,'block '+name);
    }

    for (const [type,config] of [
      ['Player leaves',{player:5}],['Mob leaves',{radius:129}],
      ['Block in range',{block:'stone',radius:33}],['Block in range',{block:'two words',radius:4}],
    ]) {
      const id='invalid';
      assert.equal((await lab.api({id,action:'save',macro:make(id,node('trigger',type,config))})).status,400);
      assert.equal((await lab.api({id,action:'save',macro:make(id,node('join','Join'),{stops:[node('bad',type,config)]})})).status,400);
    }

    const username=lab.events.nearby(2);
    const player=await until(()=>Object.values(client().entities).find(e=>e.username===username),'tracked player');
    const selectedPlayer={player:username.toUpperCase(),radius:4};
    await save('player','Player leaves',selectedPlayer);
    await setupStop('stop-player','Player leaves',selectedPlayer);
    await state('stop-player','Running');
    const wrong=lab.events.nearby(2);
    const other=await until(()=>Object.values(client().entities).find(e=>e.username===wrong),'other player');
    await move(other.id,20,2);
    await sleep(350);
    assert.equal((await rows('player')).length,0);
    assert.equal((await rows('stop-player'))[0].state,'Running');
    await move(player.id,20,2);
    await stoppedBy('stop-player','Player leaves');
    assert.equal((await state('player','Completed')).mode,'Auto');
    await despawn(player.id);
    await sleep(350);
    assert.equal((await rows('player')).length,1,'departure is not repeated when the far player despawns');
    await remove('player');

    const zombie=lab.events.spawnEntity('zombie',2,.5);
    const cow=lab.events.spawnEntity('cow',2,.5);
    const far=lab.events.spawnEntity('zombie',20,.5);
    await until(()=>client().entities[zombie] && client().entities[cow] && client().entities[far],'tracked mobs');
    const mobConfig={entity:' Minecraft:Zombie ',radius:4};
    await save('mob','Mob leaves',mobConfig);
    await setupStop('stop-mob','Mob leaves',mobConfig);
    await despawn(cow);
    await despawn(far);
    await sleep(350);
    assert.equal((await rows('mob')).length,0,'another species and already distant mob are ignored');
    assert.equal((await rows('stop-mob'))[0].state,'Running');
    await despawn(zombie);
    await stoppedBy('stop-mob','Mob leaves');
    assert.equal((await state('mob','Completed')).mode,'Auto');
    await remove('mob');

    // A recorded departure becomes stale if the same mob returns while its run waits.
    const returning=lab.events.spawnEntity('skeleton',2,.5);
    await until(()=>client().entities[returning],'returning mob spawn');
    await save('blocker','Join',{}, {auto:false,steps:[wait]});
    await testRun('blocker');
    await state('blocker','Running');
    await save('stale-mob','Mob leaves',{entity:'skeleton',radius:4},{steps:[forbidden]});
    await move(returning,9,.5);
    await state('stale-mob','Queued');
    await move(returning,2,.5);
    await stop('blocker');
    assert.match((await state('stale-mob','Interrupted')).log.at(-1),/kembali/);
    await remove('stale-mob');

    const obsidian={block:' Minecraft:Obsidian ',radius:3};
    await block('hard','obsidian');
    await save('block','Block in range',obsidian);
    await setupStop('initial-block','Block in range',obsidian);
    await stoppedBy('initial-block','Block in range');
    await save('short-block','Block in range',{...obsidian,radius:1});
    await sleep(350);
    assert.equal((await rows('block')).length,0,'existing block sets the baseline');
    await block('stone','stone');
    await sleep(350);
    await setupStop('stop-block','Block in range',obsidian);
    await state('stop-block','Running');
    await block('hard','obsidian');
    await stoppedBy('stop-block','Block in range');
    assert.equal((await state('block','Completed')).mode,'Auto');
    await sleep(350);
    assert.equal((await rows('short-block')).length,0,'the block lies outside the smaller radius');
    assert.equal((await rows('block')).length,1);
    await remove('block');

    await block('stone','stone');
    await testRun('blocker');
    await save('stale-block','Block in range',obsidian,{steps:[forbidden]});
    await block('hard','obsidian');
    await state('stale-block','Queued');
    await block('stone','stone');
    await stop('blocker');
    assert.match((await state('stale-block','Interrupted')).log.at(-1),/Blok pemicu/);
    await remove('stale-block');

    await save('delayed-block','Block in range',obsidian,{steps:[{...wait,config:{seconds:1}},forbidden]});
    await block('hard','obsidian');
    await state('delayed-block','Running');
    await block('stone','stone');
    assert.match((await state('delayed-block','Stopped')).log.at(-1),/Blok pemicu/);
    await remove('delayed-block');

    // Reconnect discards proximity samples from the previous world session.
    await save('after-reconnect','Mob leaves',{entity:'skeleton',radius:4});
    await lab.events.rejoin();
    await sleep(350);
    assert.equal((await rows('after-reconnect')).length,0);
    const next=lab.events.spawnEntity('skeleton',2,.5);
    await until(()=>client().entities[next],'mob in new session');
    await sleep(350);
    lab.events.teleport(12);
    await state('after-reconnect','Completed');
    assert.equal(client().entities[next].position.x,2,'the bot can leave range of a stationary mob');

    assert.ok(!lab.commands.includes('/should-not-run'));
  } finally {
    lab.close();
  }
});
