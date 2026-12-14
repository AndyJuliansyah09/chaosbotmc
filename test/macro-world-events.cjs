'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {setTimeout:sleep} = require('node:timers/promises');
const {mkdtempSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
process.env.MACRO_LAB_PORT = '0';
process.env.MACRO_LAB_DB = join(mkdtempSync(join(tmpdir(),'botmc-world-events-')),'test.sqlite');
const {startLab} = require('./macro-lab.cjs');

const node = (id,type,config={}) => ({id,type,config});
const wait = node('wait','Wait',{seconds:8});
const world = {from:' Minecraft:Overworld ',to:'the_nether'};
const teleport = {distance:8,world:'Minecraft:overworld'};
const night = {period:'Night'};

test('six world triggers and stops through real Minecraft packets and the member API',async ()=>{
  const lab = await startLab();
  try {
    const client = () => lab.instance.session.bot;
    async function api(body) {
      const result = await lab.api(body);
      assert.equal(result.status,200,JSON.stringify(result));
      return result;
    }
    async function until(get,label) {
      for (let i=0;i<140;i++) {
        const result = await get();
        if (result) return result;
        await sleep(30);
      }
      assert.fail(label+' · '+JSON.stringify((await api()).runs.slice(0,5)));
    }
    const rows = async id => (await api()).runs.filter(row=>row.macro===id);
    const record = (id,state) => until(async()=> (await rows(id)).find(row=>row.state===state),id+' '+state);
    const remove = id => api({id,action:'delete'});
    const make = (id,trigger,opts={}) => ({
      id,name:id,assignment:{mode:'allAccessible',bots:[]},trigger,stops:[],steps:[],auto:true,...opts,
    });
    const save = (id,type,config,opts) => api({id,action:'save',macro:make(id,node('trigger',type,config),opts)});
    const stopRun = async (id,type,config) => {
      await save(id,'Join',{}, {auto:false,stops:[node('stop',type,config)],
        steps:[wait,node('command','Chat',{text:'/must-not-send'})]});
      await api({id,action:'test',bot:'BotMC-Lokal'});
      await record(id,'Running');
    };
    const assertStopped = async (id,type) => assert.equal((await record(id,'Stopped')).log.at(-1),'Kondisi stop · '+type);
    const sendTime = async tick => {
      lab.events.time(tick);
      await until(()=>client().time.timeOfDay===Math.abs(tick)%24000,'time '+tick);
    };
    const sendPosition = async (x,expected=x,flags=0) => {
      lab.events.teleport(x,64,.5,flags);
      await until(()=>client().entity.position.x===expected,'position '+expected);
    };

    for (const [type,config] of [['World change',{from:'bad world'}],['Teleported',{distance:0}],
      ['Teleported',{distance:8,world:[]}],['Night / day',{period:'Twilight'}]]) {
      const id='invalid';
      assert.equal((await lab.api({id,action:'save',macro:make(id,node('trigger',type,config))})).status,400);
      assert.equal((await lab.api({id,action:'save',macro:make(id,node('join','Join'),{stops:[node('bad',type,config)]})})).status,400);
    }

    await save('night','Night / day',night);
    await sendTime(13000);
    await sendTime(14000);
    assert.equal((await rows('night')).length,0,'first packet and same period only establish state');
    await sendTime(23999);
    await sendTime(0);
    await stopRun('stop-night','Night / day',night);
    await sendTime(12999);
    assert.equal((await rows('stop-night'))[0].state,'Running');
    await sendTime(13000);
    await assertStopped('stop-night','Night / day');
    assert.equal((await record('night','Completed')).mode,'Auto');
    await sendTime(-16000);
    assert.equal((await rows('night')).length,1,'frozen time in the same period does not fire again');
    await save('day','Night / day',{period:'Day'});
    await sendTime(24000);
    assert.equal((await record('day','Completed')).mode,'Auto');
    await remove('day');

    await save('teleport','Teleported',teleport);
    await stopRun('stop-teleport','Teleported',teleport);
    await sendPosition(7.5);
    assert.equal((await rows('teleport')).length,0);
    assert.equal((await rows('stop-teleport'))[0].state,'Running');
    await sendPosition(8,15.5,1);
    await assertStopped('stop-teleport','Teleported');
    assert.equal((await record('teleport','Completed')).mode,'Auto');
    await sendPosition(15.5);
    assert.equal((await rows('teleport')).length,1,'position unchanged');

    await save('world','World change',world);
    await save('wrong-world','World change',{...world,to:'the_end'});
    await save('any-teleport','Teleported',{distance:8});
    await stopRun('stop-world','World change',world);
    const stale = (await api({id:'stop-world',action:'test',bot:'BotMC-Lokal'})).runs[0];
    lab.events.changeDimension('the_nether',100,false);
    await until(()=>client().game.dimension==='the_nether','respawn packet');
    await assertStopped('stop-world','World change');
    assert.equal((await rows('stop-world')).find(r=>r.id===stale).state,'Interrupted');
    assert.equal((await rows('world')).length,0,'world trigger waits for the new spawn position');
    lab.events.finishDimension(100);
    assert.equal((await record('world','Completed')).mode,'Auto');
    assert.equal(client().entity.position.x,100);
    assert.equal((await rows('wrong-world')).length,0);
    assert.equal((await rows('any-teleport')).length,0,'first position in a new world is not a teleport');
    await sendTime(13000);
    assert.equal((await rows('night')).length,1,'first time packet in destination only sets baseline');
    await sendPosition(109);
    await record('any-teleport','Completed');
    assert.equal((await rows('teleport')).length,1,'dimension filter rejects a nether teleport');

    await save('reverse','World change',{from:'the_nether',to:'overworld'});
    await stopRun('mismatched-stop','World change',world);
    lab.events.changeDimension('overworld',.5);
    await record('reverse','Completed');
    assert.equal((await record('mismatched-stop','Stopped')).log.at(-1),'Dimensi berubah.',
      'the generic dimension guard still applies when the configured stop does not match');
    assert.equal((await rows('world')).length,1,'reversed transition is filtered');
    await lab.events.rejoin();
    await sleep(400);
    assert.equal((await rows('world')).length,1,'reconnect does not fire World change');
    assert.equal((await rows('any-teleport')).length,1,'login placement does not fire Teleported');

    await save('after-death','Death',{});
    lab.events.death();
    await until(()=>client().health===0,'death in overworld');
    lab.events.changeDimension('the_nether',90);
    await record('after-death','Completed');
    assert.equal((await rows('world')).length,1,'death and respawn do not trigger World change Auto');
    assert.equal((await rows('any-teleport')).length,1,'respawn placement is not a teleport');
    assert.ok(!lab.commands.includes('/must-not-send'));
  } finally {
    lab.close();
  }
});
