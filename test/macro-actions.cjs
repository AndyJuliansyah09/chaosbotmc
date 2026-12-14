'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {setTimeout:sleep} = require('node:timers/promises');
const {mkdtempSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {Vec3} = require('vec3');
const {Session} = require('../src/session');
process.env.MACRO_LAB_PORT = '0';
process.env.MACRO_LAB_DB = join(mkdtempSync(join(tmpdir(),'botmc-actions-')),'test.sqlite');
const {startLab} = require('./macro-lab.cjs');

const node = (id,type,config={}) => ({id,type,config});
const put = (value) => node('value','Set variable',{name:'target',source:'Manual',valueType:'Text',value});
const sneak = seconds => node('sneak','Sneak once',{seconds});
const look = (yaw,pitch) => node('look','Look',{yaw,pitch});
const variable = node('aim','Look at variable',{variable:'target'});
const forbidden = node('command','Chat',{text:'/after-cancel'});

test('look and sneak send Minecraft packets and clean up on cancellation',async ()=>{
  const lab = await startLab();
  try {
    const packets = lab.actionPackets;
    const client = () => lab.instance.session.bot;
    async function api(body) {
      const result = await lab.api(body);
      assert.equal(result.status,200,JSON.stringify(result));
      return result;
    }
    async function until(get,label) {
      for (let i=0;i<130;i++) {
        const value = await get();
        if (value) return value;
        await sleep(30);
      }
      assert.fail(label+' · '+JSON.stringify((await api()).runs.slice(0,4)));
    }
    const make = (id,steps,opts={}) => ({
      id,name:id,auto:false,assignment:{mode:'allAccessible',bots:[]},
      trigger:node('trigger','Join'),stops:[],steps,...opts,
    });
    const save = (id,steps,opts) => api({id,action:'save',macro:make(id,steps,opts)});
    const start = async id => (await api({id,action:'test',bot:'BotMC-Lokal'})).runs[0];
    const terminal = id => until(async()=> (await api()).runs.find(r=>r.id===id && r.finish),'run '+id);
    const completed = async id => {
      const result = await terminal(await start(id));
      assert.equal(result.state,'Completed',result.log.join(' → '));
    };
    function sawLook(offset,yaw,pitch) {
      const deviation = (a,b) => Math.abs(((a-b+180)%360+360)%360-180);
      return packets.look.slice(offset).some(p=>deviation(p.yaw,yaw)<.2 && Math.abs(p.pitch-pitch)<.2);
    }
    const lookPacket = (offset,yaw,pitch) => until(()=>sawLook(offset,yaw,pitch),'rotation '+yaw+' '+pitch);
    await until(()=>client().blockAt(new Vec3(.5,64,.5)),'loaded world');
    for (const step of [
      look(361,0),look(0,-91),node('e','Look at entity',{entity:' ',radius:5}),
      node('b','Look at block',{x:0,y:64.5,z:2}),node('v','Look at variable',{variable:'target.position'}),
      sneak(0),sneak(31),
    ]) {
      const id='invalid';
      assert.equal((await lab.api({id,action:'save',macro:make(id,[step])})).status,400);
    }

    let from = packets.look.length;
    await save('angles',[look(90,25),node('next','Look',{yaw:-180,pitch:-30})]);
    await completed('angles');
    await lookPacket(from,90,25);
    await lookPacket(from,-180,-30);
    const angles = packets.look.slice(from);
    assert.ok(angles.findIndex(p=>Math.abs(p.pitch-25)<.2)<angles.findIndex(p=>Math.abs(p.pitch+30)<.2));

    const first = lab.events.spawnEntity('zombie',4.5,.5);
    const nearest = lab.events.spawnEntity('zombie',.5,2.5);
    await until(()=>client().entities[first] && client().entities[nearest],'two entity targets');
    const eyeHeight = client().entity.eyeHeight;
    const targetHeight = client().entities[nearest].height/2;
    from = packets.look.length;
    await save('entity',[node('aim','Look at entity',{entity:'minecraft:ZOMBIE',radius:8})]);
    await completed('entity');
    await lookPacket(from,0,Math.atan2(eyeHeight-targetHeight,2)*180/Math.PI);
    from = packets.look.length;
    await save('entity-id',[node('aim','Look at entity',{entity:String(first),radius:8})]);
    await completed('entity-id');
    await lookPacket(from,-90,Math.atan2(eyeHeight-targetHeight,4)*180/Math.PI);

    await save('block',[node('block','Look at block',{x:0,y:64,z:2,world:'Minecraft:overworld'})]);
    from = packets.look.length;
    await completed('block');
    await lookPacket(from,0,Math.atan2(eyeHeight-.5,2)*180/Math.PI);
    from = packets.look.length;
    await save('variable',[put('-2.5 65.62 .5'),variable]);
    await completed('variable');
    await lookPacket(from,90,0);
    from = packets.look.length;
    await save('foreach',[{...node('each','For each',{collection:'Nearby entities',radius:3,filter:'zombie',binding:'target',limit:1}),
      body:[variable]}]);
    await completed('foreach');
    await lookPacket(from,0,Math.atan2(eyeHeight,2)*180/Math.PI);

    const invalidTargets = [
      [[node('missing','Look at entity',{entity:'missing',radius:8})],/target tidak ditemukan/],
      [[node('block','Look at block',{x:0,y:64,z:2,world:'the_nether'})],/dimensi bot tidak cocok/],
      [[node('block','Look at block',{x:300,y:64,z:200})],/belum dimuat/],
      [[node('block','Look at block',{x:0,y:70,z:2})],/blok target kosong/],
      [[variable],/belum diisi/],
      [[put('1 2 Infinity'),variable],/koordinat X Y Z/],
    ];
    for (const [index,[steps,message]] of invalidTargets.entries()) {
      const id='bad-'+index;
      await save(id,steps);
      const result = await terminal(await start(id));
      assert.equal(result.state,'Failed');
      assert.match(result.log.at(-1),message);
    }

    let offset = packets.sneak.length;
    await save('sneak',[sneak(1)]);
    await completed('sneak');
    await until(()=>packets.sneak.length===offset+2,'sneak start and release');
    assert.deepEqual(packets.sneak.slice(offset).map(p=>p.active),[true,false]);
    assert.ok(packets.sneak[offset+1].at-packets.sneak[offset].at>=900);

    await save('interrupt',[sneak(10),forbidden]);
    for (const action of ['dashboard','manual','death']) {
      offset = packets.sneak.length;
      const run = await start('interrupt');
      await until(()=>packets.sneak[offset]?.active,'sneak before '+action);
      if (action==='dashboard') await api({id:'interrupt',action:'stop'});
      if (action==='manual') {
        const session=lab.instance.session;
        session.inst=lab.instance;
        await Session.prototype.setManual.call(session,true);
        await Session.prototype.setManual.call(session,false);
      }
      if (action==='death') lab.events.death();
      assert.equal((await terminal(run)).state,'Stopped');
      await until(()=>packets.sneak[offset+1]?.active===false,'sneak release '+action);
      assert.equal(client().getControlState('sneak'),false);
    }
    await until(()=>client().health>0,'respawn');
    // The shared Death fixture restores health only. Restore position before testing more look packets.
    lab.events.teleport(.75);
    await until(()=>client().entity.position.x===.75,'post-respawn position');

    await save('menu',[sneak(1)]);
    lab.events.shop('good');
    await until(()=>client().currentWindow,'shop open');
    const beforeMenu = packets.sneak.length;
    assert.match((await terminal(await start('menu'))).log.at(-1),/tutup menu/);
    assert.equal(packets.sneak.length,beforeMenu);
    lab.events.closeshop();
    await until(()=>!client().currentWindow,'shop closed');

    from = packets.look.length;
    await save('auto',[look(45,15)],{auto:true,trigger:node('join','Player joins',{player:'Visitor'})});
    await lab.events.player();
    const auto = await until(async()=> (await api()).runs.find(r=>r.macro==='auto' && r.finish),'auto look');
    assert.equal(auto.state,'Completed',auto.log.join(' → '));
    assert.equal(auto.mode,'Auto');
    await lookPacket(from,45,15);
    offset = packets.sneak.length;
    const disconnected = await start('interrupt');
    await until(()=>packets.sneak[offset]?.active,'sneak before disconnect');
    const previousClient = client();
    await lab.events.rejoin();
    assert.equal((await terminal(disconnected)).state,'Stopped');
    assert.equal(previousClient.getControlState('sneak'),false);
    assert.equal(client().getControlState('sneak'),false);
    assert.ok(!lab.commands.includes('/after-cancel'));
  } finally {lab.close();}
});
