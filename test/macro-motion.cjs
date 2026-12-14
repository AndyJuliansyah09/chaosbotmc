'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {setTimeout:sleep} = require('node:timers/promises');
const {mkdtempSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
process.env.MACRO_LAB_PORT = '0';
process.env.MACRO_LAB_DB = join(mkdtempSync(join(tmpdir(),'botmc-motion-')),'test.sqlite');
const {startLab} = require('./macro-lab.cjs');

const node = (id,type,config={}) => ({id,type,config});
const movement = (direction='Forward',mode='Walk',seconds=1)=>node('move','Move',{direction,mode,seconds});
const still = {epsilon:.1,seconds:1};
const tool = {hand:'Main hand',item:'minecraft:iron_pickaxe',remaining:5};
const wait = seconds => node('wait','Wait',{seconds});
const invalidChat = node('command','Chat',{text:'/must-not-send'});

test('Move, stillness and durability work through the member API and Minecraft packets',async ()=>{
  const lab = await startLab({physicsEnabled:true});
  try {
    const client=()=>lab.instance.session.bot;
    async function api(body) {
      const result=await lab.api(body);
      assert.equal(result.status,200,JSON.stringify(result));
      return result;
    }
    async function until(get,label) {
      for (let i=0;i<210;i++) {
        const value=await get();
        if (value) return value;
        await sleep(25);
      }
      assert.fail(label+' · '+JSON.stringify((await api()).runs.slice(0,5)));
    }
    const make=(id,steps,opts={})=>({
      id,name:id,auto:false,assignment:{mode:'allAccessible',bots:[]},
      trigger:node('join','Join'),stops:[],steps,...opts,
    });
    const save=(id,steps,opts)=>api({id,action:'save',macro:make(id,steps,opts)});
    const start=async id=>(await api({id,action:'test',bot:'BotMC-Lokal'})).runs[0];
    const rows=async id=>(await api()).runs.filter(r=>r.macro===id);
    const state=(id,wanted)=>until(async()=> (await rows(id)).find(r=>r.state===wanted),id+' '+wanted);
    const end=id=>until(async()=> (await api()).runs.find(r=>r.id===id && r.finish),'run '+id);
    const completed=async id=>{
      const result=await end(await start(id));
      assert.equal(result.state,'Completed',result.log.join(' → '));
      return result;
    };
    const stop=id=>api({id,action:'stop'});
    const remove=id=>api({id,action:'delete'});
    const lookAtSouth=()=>lab.events.teleport(7.5,64,6);
    const centered=()=>until(()=>client().entity.position.distanceTo({x:7.5,y:64,z:6})<.08 && client().entity.onGround,'centered bot');
    await until(()=>client().entity.onGround,'initial ground');
    lookAtSouth();
    await centered();
    const bad = [
      make('bad',[movement('Left','Sprint')]),
      make('bad',[movement('Forward','Walk',31)]),
      make('bad',[],{trigger:node('trigger','Bot stops moving',{...still,epsilon:-1})}),
      make('bad',[],{stops:[node('stop','Bot stops moving',{...still,seconds:31})]}),
      make('bad',[],{trigger:node('worn','Tool durability',{...tool,remaining:-1})}),
    ];
    for (const macro of bad) assert.equal((await lab.api({id:'bad',action:'save',macro})).status,400);

    await save('idle-edge',[],{auto:true,trigger:node('idle','Bot stops moving',still)});
    await sleep(1300);
    assert.equal((await rows('idle-edge')).length,0,'idle at startup does not cause an edge');
    await save('idle-if',[{...node('quiet','If',{check:'Bot is still',...still}),yes:[],no:[]}]);
    assert.ok((await completed('idle-if')).log.includes('Yes'));

    const movingCheck = {...node('until','Repeat',{repeatMode:'Until',limit:3,check:'Bot is still',...still}),body:[node('delay','Wait',{seconds:1})]};
    await save('move-stop',[movement(),wait(4),invalidChat],{
      stops:[node('idle','Bot stops moving',still)],
    });
    const packetStart = lab.actionPackets.position.length;
    await start('move-stop');
    assert.match((await state('move-stop','Stopped')).log.at(-1),/Bot stops moving/);
    assert.equal((await state('idle-edge','Completed')).mode,'Auto');
    assert.ok(lab.actionPackets.position.slice(packetStart).some(p=>p.z>7),'server received forward movement');
    assert.equal(client().getControlState('forward'),false);
    await sleep(400);
    assert.equal((await rows('idle-edge')).length,1);
    lookAtSouth();
    await centered();
    await sleep(1400);
    assert.equal((await rows('idle-edge')).length,1,'a server teleport sets a new movement baseline');
    await remove('idle-edge');

    await save('repeat',[movement('Back'),movingCheck]);
    const repeat = await completed('repeat');
    assert.ok(repeat.log.some(line=>line.startsWith('Repeat ·')));

    lookAtSouth();
    await centered();
    const sprintStart = lab.actionPackets.sprint.length;
    await save('sprint',[movement('Forward','Sprint',7),invalidChat]);
    const sprintRun = await start('sprint');
    await until(()=>lab.actionPackets.sprint[sprintStart]?.active,'sprint start packet');
    await stop('sprint');
    assert.equal((await end(sprintRun)).state,'Stopped');
    await until(()=>lab.actionPackets.sprint[sprintStart+1]?.active===false,'sprint release packet');
    assert.equal(client().getControlState('forward'),false);
    assert.equal(client().getControlState('sprint'),false);
    await save('strafe',[movement('Left')]);
    lookAtSouth();
    await centered();
    await completed('strafe');
    assert.ok(client().entity.position.x>8.5,'left facing south moves east');

    await save('equip',[node('equip','Hold item',{hand:'Main hand',item:'iron_pickaxe'})]);
    await completed('equip');
    lab.events.worn();
    await until(()=>client().heldItem?.durabilityUsed===245,'existing worn item');
    await save('worn',[],{auto:true,trigger:node('tool','Tool durability',tool)});
    await sleep(400);
    assert.equal((await rows('worn')).length,0,'an already worn tool does not trigger on arm');
    lab.events.fresh();
    await until(()=>client().heldItem?.durabilityUsed===0,'replacement tool');
    await sleep(350);
    lab.events.worn();
    assert.equal((await state('worn','Completed')).mode,'Auto');
    await sleep(500);
    assert.equal((await rows('worn')).length,1);
    await remove('worn');

    await save('blocker',[wait(6)]);
    await start('blocker');
    await state('blocker','Running');
    lab.events.fresh();
    await until(()=>client().heldItem?.durabilityUsed===0,'fresh tool before arming');
    await save('stale',[invalidChat],{auto:true,trigger:node('tool','Tool durability',tool)});
    lab.events.worn();
    await state('stale','Queued');
    lab.events.fresh();
    await until(()=>client().heldItem?.durabilityUsed===0,'fresh tool before dequeuing');
    await stop('blocker');
    assert.match((await state('stale','Interrupted')).log.at(-1),/Alat pemicu/);
    await remove('stale');

    await save('delayed-wear',[wait(1.5),invalidChat],{auto:true,trigger:node('tool','Tool durability',tool)});
    lab.events.worn();
    await state('delayed-wear','Running');
    lab.events.fresh();
    await until(()=>client().heldItem?.durabilityUsed===0,'fresh tool before first action');
    assert.match((await state('delayed-wear','Stopped')).log.at(-1),/Alat pemicu/);

    client().physicsEnabled=false;
    await save('disabled',[movement()]);
    const disabled=await end(await start('disabled'));
    assert.equal(disabled.state,'Failed');
    assert.match(disabled.log.at(-1),/physics bot harus aktif/);
    assert.ok(!lab.commands.includes('/must-not-send'));
  } finally { lab.close(); }
});
