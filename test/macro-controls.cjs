'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {setTimeout:sleep} = require('node:timers/promises');
const {mkdtempSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {Session} = require('../src/session');
process.env.MACRO_LAB_PORT = '0';
process.env.MACRO_LAB_DB = join(mkdtempSync(join(tmpdir(),'botmc-controls-')),'test.sqlite');
const {startLab} = require('./macro-lab.cjs');

const node = (id,type,config={}) => ({id,type,config});
const holdSneak = (maxHold=10) => node('sneak','Hold sneak',{maxHold});
const holdJump = (maxHold=10) => node('jump','Hold jump',{maxHold});
const releaseSneak = node('up','Release sneak');
const releaseJump = node('land','Release jump');
const once = node('once','Jump once',{timeout:3});
const wait = seconds => node('wait','Wait',{seconds});
const blocked = node('blocked','Chat',{text:'/after-stop'});

test('five control actions use real movement and release only their own input',async ()=>{
  const lab = await startLab({physicsEnabled:true});
  try {
    const client = () => lab.instance.session.bot;
    const packets = lab.actionPackets;
    async function api(body) {
      const result = await lab.api(body);
      assert.equal(result.status,200,JSON.stringify(result));
      return result;
    }
    async function until(get,label) {
      for (let i=0;i<190;i++) {
        const value = await get();
        if (value) return value;
        await sleep(25);
      }
      assert.fail(label+' · '+JSON.stringify((await api()).runs.slice(0,3)));
    }
    const make = (id,steps,opts={}) => ({
      id,name:id,auto:false,assignment:{mode:'allAccessible',bots:[]},
      trigger:node('join','Join'),stops:[],steps,...opts,
    });
    const save = (id,steps,opts) => api({id,action:'save',macro:make(id,steps,opts)});
    const start = async id => (await api({id,action:'test',bot:'BotMC-Lokal'})).runs[0];
    const terminal = id => until(async()=> (await api()).runs.find(r=>r.id===id && r.finish),'run '+id);
    const grounded = () => until(()=>client().entity.onGround && client().jumpTicks===0,'grounded bot');
    const completed = async id => {
      const result = await terminal(await start(id));
      assert.equal(result.state,'Completed',result.log.join(' → '));
    };
    function jumpCount(offset) {
      const positions = packets.position.slice(offset);
      return positions.filter((p,i)=>p.y>64.1 && (i===0 || positions[i-1].y<=64.1)).length;
    }
    function inputReleased() {
      assert.equal(client().getControlState('sneak'),false);
      assert.equal(client().getControlState('jump'),false);
      assert.equal(client().jumpQueued,false);
    }
    await grounded();
    for (const bad of [holdSneak(0),holdJump(31),node('x','Jump once',{timeout:0})]) {
      assert.equal((await lab.api({id:'bad',action:'save',macro:make('bad',[bad])})).status,400);
    }

    let offset = packets.position.length;
    await save('once',[once]);
    await completed('once');
    await grounded();
    await sleep(180);
    assert.equal(jumpCount(offset),1,'one takeoff reaches the server');
    inputReleased();

    offset = packets.position.length;
    await save('hold',[holdJump(4),wait(2),releaseJump]);
    await completed('hold');
    await grounded();
    assert.ok(jumpCount(offset)>=2,'held jump repeats after landing');
    const afterRelease = jumpCount(offset);
    await sleep(500);
    assert.equal(jumpCount(offset),afterRelease);
    inputReleased();

    let sneakOffset = packets.sneak.length;
    await save('sneak',[holdSneak(6),wait(1),releaseSneak]);
    await completed('sneak');
    await until(()=>packets.sneak.length===sneakOffset+2,'explicit sneak release');
    assert.deepEqual(packets.sneak.slice(sneakOffset).map(p=>p.active),[true,false]);
    assert.ok(packets.sneak[sneakOffset+1].at-packets.sneak[sneakOffset].at>=900);

    // Both control timers expire while Wait is still running.
    await save('timeout',[holdSneak(1),holdJump(1),wait(2.5)]);
    offset = packets.position.length;
    sneakOffset = packets.sneak.length;
    const timed = await start('timeout');
    await until(()=>packets.sneak[sneakOffset+1]?.active===false && !client().getControlState('jump'),'both timer releases');
    const timedState = (await api()).runs.find(r=>r.id===timed);
    assert.equal(timedState.state,'Running');
    assert.ok(jumpCount(offset)>=1);
    assert.equal((await terminal(timed)).state,'Completed');
    await grounded();
    inputReleased();

    await save('cancel',[holdSneak(),holdJump(),wait(8),blocked]);
    for (const reason of ['dashboard','manual','menu','dimension','disconnect']) {
      await grounded();
      const old = client();
      const startingSneaks = packets.sneak.length;
      const run = await start('cancel');
      await until(()=>old.getControlState('jump') && packets.sneak[startingSneaks]?.active,'inputs before '+reason);
      if (reason==='dashboard') await api({id:'cancel',action:'stop'});
      if (reason==='manual') {
        const session = lab.instance.session;
        session.inst=lab.instance;
        await Session.prototype.setManual.call(session,true);
        await Session.prototype.setManual.call(session,false);
      }
      if (reason==='menu') lab.events.shop('good');
      // Stop at the respawn packet, then return to the original loaded world in a new session.
      if (reason==='dimension') lab.events.changeDimension('the_nether',30);
      if (reason==='disconnect') await lab.events.rejoin();
      const result = await terminal(run);
      assert.equal(result.state,'Stopped',result.log.join(' → '));
      assert.equal(old.getControlState('sneak'),false);
      assert.equal(old.getControlState('jump'),false);
      assert.equal(old.jumpQueued,false);
      if (reason==='menu') {
        assert.match(result.log.at(-1),/Menu terbuka/);
        lab.events.closeshop();
        await until(()=>!client().currentWindow,'closed shop');
      }
      if (reason==='dimension') await lab.events.rejoin();
      inputReleased();
    }

    // A release step does not change viewer/plugin input that the macro did not acquire.
    await grounded();
    const bot = client();
    bot.setControlState('sneak',true);
    await save('unowned',[releaseSneak]);
    await completed('unowned');
    assert.equal(bot.getControlState('sneak'),true);
    await save('already-held',[holdSneak()]);
    const duplicate = await terminal(await start('already-held'));
    assert.equal(duplicate.state,'Failed');
    assert.match(duplicate.log.at(-1),/sudah digunakan/);
    assert.equal(bot.getControlState('sneak'),true);
    bot.setControlState('sneak',false);

    const boxed = {...node('lock','One at a time',{task:'control-test',timeout:2}),body:[holdSneak()]};
    await save('lease',[boxed,wait(1)]);
    const lease = await start('lease');
    await until(async()=> (await api()).runs.find(r=>r.id===lease && r.log.includes('Giliran selesai · control-test')),'release at end of lease');
    inputReleased();
    assert.equal((await terminal(lease)).state,'Completed');
    // Force a short timeout in a loaded chunk without reaching the floor.
    await save('jump-timeout',[node('timeout','Jump once',{timeout:1})]);
    const at = bot.entity.position.clone();
    // Keep the chunk loaded and force a timeout before the next takeoff by blocking ground readiness.
    const descriptor = Object.getOwnPropertyDescriptor(bot.entity,'onGround');
    Object.defineProperty(bot.entity,'onGround',{configurable:true,get:()=>false,set(){}});
    try {
      const result = await terminal(await start('jump-timeout'));
      assert.equal(result.state,'Failed');
      assert.match(result.log.at(-1),/timeout/);
      inputReleased();
    } finally {
      Object.defineProperty(bot.entity,'onGround',descriptor);
      lab.events.teleport(at.x,64,at.z);
    }
    await grounded();
    const autoOffset = packets.position.length;
    await save('auto-jump',[once],{auto:true,trigger:node('join','Player joins',{player:'Visitor'})});
    await lab.events.player();
    const auto = await until(async()=> (await api()).runs.find(r=>r.macro==='auto-jump' && r.finish),'Auto Jump once');
    assert.equal(auto.state,'Completed',auto.log.join(' → '));
    assert.equal(auto.mode,'Auto');
    await grounded();
    assert.equal(jumpCount(autoOffset),1);
    inputReleased();
    bot.physicsEnabled=false;
    await save('disabled',[once]);
    const disabled = await terminal(await start('disabled'));
    assert.equal(disabled.state,'Failed');
    assert.match(disabled.log.at(-1),/physics bot harus aktif/);
    inputReleased();
    assert.ok(!lab.commands.includes('/after-stop'));
  } finally {lab.close();}
});
