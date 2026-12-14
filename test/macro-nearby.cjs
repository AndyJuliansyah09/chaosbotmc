'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {setTimeout:sleep} = require('node:timers/promises');
const {mkdtempSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {Vec3} = require('vec3');

process.env.MACRO_LAB_PORT = '0';
process.env.MACRO_LAB_DB = join(mkdtempSync(join(tmpdir(),'botmc-nearby-')),'test.sqlite');
const {startLab} = require('./macro-lab.cjs');
const node = (id,type,config={}) => ({id,type,config});
const waiter = node('pause','Wait',{seconds:7});

test('nearby options through the member API and Minecraft packets',async ()=>{
  const lab = await startLab();
  try {
    const client = () => lab.instance.session.bot;
    async function api(body) {
      const result = await lab.api(body);
      assert.equal(result.status,200,JSON.stringify(result));
      return result;
    }
    async function until(get,label) {
      for (let i=0;i<120;i++) {
        const value = await get();
        if (value) return value;
        await sleep(30);
      }
      assert.fail(label+' · '+JSON.stringify((await api()).runs.slice(0,4)));
    }
    const save = async (id,trigger,steps=[],opts={}) => (await api({id,action:'save',macro:{
      id,name:id,assignment:{mode:'allAccessible',bots:[]},trigger,steps,stops:[],auto:true,...opts,
    }})).macro;
    const rows = async id => (await api()).runs.filter(run=>run.macro===id);
    const run = async (id,state) => until(async()=> (await rows(id)).find(row=>row.state===state),id+' '+state);
    const testRun = async id => (await api({id,action:'test',bot:'BotMC-Lokal'})).runs[0];
    const finish = async id => until(async()=> (await api()).runs.find(row=>row.id===id && row.finish),'finish '+id);

    const player = node('trigger','Player appears',{player:'VISITOR',radius:4});
    await save('player',player);
    lab.events.player();
    lab.events.nearby(12);
    await sleep(350);
    assert.equal((await rows('player')).length,0,'tab-list player or remote entity should not start Auto');
    lab.events.nearby(2);
    assert.equal((await run('player','Completed')).mode,'Auto');
    await sleep(350);
    assert.equal((await rows('player')).length,1,'stationary player should not retrigger');
    await api({id:'player',action:'delete'});

    const mob = node('trigger','Mob appears',{entity:' minecraft:Zombie ',radius:5});
    await save('mob',mob);
    await sleep(350);
    assert.equal((await rows('mob')).length,0,'existing mobs establish the baseline');
    lab.events.spawnEntity('cow',2,.5);
    lab.events.spawnEntity('item',2,.5);
    const id = lab.events.spawnEntity('zombie',9,.5);
    await until(()=>client().entities[id],'far zombie packet');
    await sleep(350);
    assert.equal((await rows('mob')).length,0,'wrong species and remote zombies must be ignored');
    lab.events.moveEntity(id,4.5,.5);
    await run('mob','Completed');
    lab.events.moveEntity(id,9,.5);
    await until(()=>client().entities[id]?.position.x===9,'move away');
    await sleep(350);
    lab.events.moveEntity(id,4.5,.5);
    await until(async()=> (await rows('mob')).filter(r=>r.state==='Completed').length===2,'same entity can re-enter');
    await api({id:'mob',action:'delete'});

    await save('blocked',node('join','Join'),[waiter],{auto:false});
    await testRun('blocked');
    await run('blocked','Running');
    await save('stale',mob,[node('send','Chat',{text:'/must-not-run'})]);
    const stale = lab.events.spawnEntity('zombie',3.5,.5);
    await run('stale','Queued');
    lab.events.removeEntity(stale);
    await until(()=>!client().entities[stale],'despawn queued trigger');
    await api({id:'blocked',action:'stop'});
    assert.match((await run('stale','Interrupted')).log.at(-1),/Entitas pemicu/);
    assert.ok(!lab.commands.includes('/must-not-run'));
    await api({id:'stale',action:'delete'});

    // A trigger may be valid leaving the queue and expire before the first action.
    await save('delayed',mob,[node('pause','Wait',{seconds:1}),node('send','Chat',{text:'/must-not-run'})]);
    const departing = lab.events.spawnEntity('zombie',3.5,.5);
    await run('delayed','Running');
    lab.events.removeEntity(departing);
    assert.match((await run('delayed','Stopped')).log.at(-1),/Entitas pemicu/);
    assert.ok(!lab.commands.includes('/must-not-run'));
    await api({id:'delayed',action:'delete'});

    const check = (id,type,config) => ({...node(id,'If',{check:type,...config}),yes:[],no:[]});
    const named = {entity:'minecraft:zombie',radius:5};
    const checks = [
      check('visible','Entity in view',{...named,sight:'Visible',entity:String(id)}),
      check('tracked','Entity in view',{...named,sight:'Tracked',entity:String(id)}),
      check('gone','Entity is gone',{...named,entity:String(id)}),
      check('unknown','Entity is gone',{...named,entity:'missing'}),
      {...node('repeat','Repeat',{repeatMode:'While',limit:1,check:'Entity in view',entity:'missing',radius:5,sight:'Tracked'}),body:[]},
    ];
    const saved = await save('checks',mob,checks,{auto:false});
    for (const [index,key,value] of [[0,'sight','Invalid'],[1,'radius',129],[2,'entity',' ']]) {
      const invalid = structuredClone(saved);
      invalid.steps[index].config[key] = value;
      assert.equal((await lab.api({id:'checks',action:'save',macro:invalid})).status,400);
    }
    const branches = async expected => {
      const result = await finish(await testRun('checks'));
      assert.equal(result.state,'Completed',result.log.join(' → '));
      assert.deepEqual(result.log.filter(x=>x==='Yes'||x==='No'),expected);
    };
    await branches(['Yes','Yes','No','Yes']);
    lab.events.wall(true);
    await until(()=>client().blockAt(new Vec3(2,65,0))?.name==='stone','wall packet');
    await branches(['No','Yes','No','Yes']);
    lab.events.removeEntity(id);
    await until(()=>!client().entities[id],'target despawn packet');
    await branches(['No','No','Yes','Yes']);

    const target = lab.events.spawnEntity('cow',4.5,.5);
    await until(()=>client().entities[target],'Repeat target');
    await save('repeat',node('join','Join'),[
      {...node('loop','Repeat',{repeatMode:'Until',limit:2,check:'Entity is gone',entity:'cow',radius:5}),
        body:[node('wait','Wait',{seconds:1})]},
    ],{auto:false});
    const repeating = await testRun('repeat');
    await run('repeat','Running');
    // A second cow from the filter test is still nearby. Move both beyond the radius.
    for (const entity of Object.values(client().entities).filter(entity=>entity.name==='cow')) {
      lab.events.moveEntity(entity.id,10,.5);
    }
    const repeated = await finish(repeating);
    assert.equal(repeated.state,'Completed',repeated.log.join(' → '));
    assert.deepEqual(repeated.log.filter(x=>x.startsWith('Repeat ·')),['Repeat · 1 / 2']);

    await save('stop',node('join','Join'),[waiter],{auto:false,stops:[node('mob','Mob appears',{entity:'skeleton',radius:5})]});
    const first = await testRun('stop');
    await run('stop','Running');
    lab.events.spawnEntity('item',1,.5);
    lab.events.spawnEntity('skeleton',10,.5);
    await sleep(350);
    assert.equal((await rows('stop'))[0].state,'Running');
    lab.events.spawnEntity('skeleton',3,.5);
    const stopped = await finish(first);
    assert.equal(stopped.state,'Stopped');
    assert.match(stopped.log.at(-1),/Mob appears/);
    assert.equal((await finish(await testRun('stop'))).state,'Stopped','presence before run also stops it');

    // Existing tracked mobs should not re-trigger Auto after a reconnect boundary.
    const current = await save('reconnect',mob);
    await lab.events.rejoin();
    await sleep(350);
    assert.equal((await rows('reconnect')).length,0);
    lab.events.spawnEntity('zombie',3,.5);
    assert.equal((await run('reconnect','Completed')).mode,'Auto');
    assert.equal((await api()).macros.find(m=>m.id==='reconnect').version,current.version);
  } finally {
    lab.close();
  }
});
