'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {setTimeout:sleep} = require('node:timers/promises');
const {mkdtempSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {Vec3} = require('vec3');
process.env.MACRO_LAB_PORT = '0';
process.env.MACRO_LAB_DB = join(mkdtempSync(join(tmpdir(),'botmc-sign-')),'test.sqlite');
const {startLab} = require('./macro-lab.cjs');

const node=(id,type,config={})=>({id,type,config});
const sign={x:2,y:64,z:2,side:'Front'};
const back={...sign,side:'Back'};
const other={...sign,x:3};
const click=(target='2 64 2',hand='Main hand')=>node('click','Right click once',{target,hand});
const write=(config=sign,text='Baris pertama')=>node('write','Write on sign',{...config,line1:text,line3:'Ketiga'});
const wait=seconds=>node('wait','Wait',{seconds});
const checkSign=(id,position)=>({...node(id,'If',{check:'Sign is open',...position}),yes:[],no:[]});

test('sign triggers, conditions, writes and one-shot right clicks use Minecraft packets',async ()=>{
  const lab=await startLab();
  try {
    const client=()=>lab.instance.session.bot;
    async function api(body) {
      const result=await lab.api(body);
      assert.equal(result.status,200,JSON.stringify(result));
      return result;
    }
    async function until(get,label) {
      for (let i=0;i<190;i++) {
        const value=await get();
        if (value) return value;
        await sleep(25);
      }
      assert.fail(label+' · '+JSON.stringify((await api()).runs.slice(0,5)));
    }
    const make=(id,steps,opts={})=>({
      id,name:id,auto:false,assignment:{mode:'allAccessible',bots:[]},trigger:node('join','Join'),stops:[],steps,...opts,
    });
    const save=(id,steps,opts)=>api({id,action:'save',macro:make(id,steps,opts)});
    const start=async id=>(await api({id,action:'test',bot:'BotMC-Lokal'})).runs[0];
    const end=id=>until(async()=> (await api()).runs.find(r=>r.id===id && r.finish),'run '+id);
    const rows=async id=>(await api()).runs.filter(r=>r.macro===id);
    const state=(id,wanted)=>until(async()=> (await rows(id)).find(r=>r.state===wanted),id+' '+wanted);
    const completed=async id=>{
      const result=await end(await start(id));
      assert.equal(result.state,'Completed',result.log.join(' → '));
      return result;
    };
    const remove=id=>api({id,action:'delete'});
    const stop=id=>api({id,action:'stop'});
    async function place(position,present=true) {
      lab.events.placeSign(position,present);
      await until(()=>client().blockAt(new Vec3(position.x,position.y,position.z))?.name===(present?'oak_sign':'air'),'block update');
    }
    await place(sign);
    await place(other);
    for (const step of [write(sign,'x'.repeat(46)),write(sign,'newline\n'),write({ ...sign,side:'Top' }),
      click('2 64'),click('2 64 2','Off hand'),checkSign('bad',{...sign,x:2.5})]) {
      assert.equal((await lab.api({id:'bad',action:'save',macro:make('bad',[step])})).status,400);
    }
    for (const position of [{...sign,x:'2'},{...sign,side:'Top'}]) {
      const macro=make('bad',[],{trigger:node('sign','Sign opens',position)});
      assert.equal((await lab.api({id:'bad',action:'save',macro})).status,400);
    }

    await save('click-write',[checkSign('initial',sign),click(),write(),checkSign('after',sign)]);
    const result=await completed('click-write');
    assert.deepEqual(result.log.filter(line=>line==='Yes' || line==='No'),['No','No']);
    await until(()=>lab.signs.writes.length===1,'front write packet');
    assert.deepEqual(lab.signs.writes[0],{location:{x:2,y:64,z:2},isFrontText:true,lines:['Baris pertama','','Ketiga','']});
    assert.deepEqual(lab.signs.clicks.map(({x,y,z,hand})=>[x,y,z,hand]),[[2,64,2,0]]);

    await save('auto-sign',[checkSign('front',sign),checkSign('back',back),write(back,'Belakang')],{
      auto:true,trigger:node('sign','Sign opens',back),
    });
    lab.events.openSign(sign);
    lab.events.openSign({...other,side:'Back'});
    await sleep(180);
    assert.equal((await rows('auto-sign')).length,0);
    lab.events.openSign(back);
    const auto=await state('auto-sign','Completed');
    assert.equal(auto.mode,'Auto');
    assert.deepEqual(auto.log.filter(line=>line==='Yes' || line==='No'),['No','Yes']);
    await until(()=>lab.signs.writes.length===2,'back write packet');
    assert.deepEqual(lab.signs.writes.at(-1),{location:{x:2,y:64,z:2},isFrontText:false,lines:['Belakang','','Ketiga','']});
    await remove('auto-sign');

    await save('sign-stop',[wait(6),node('send','Chat',{text:'/must-not-run'})],{stops:[node('stop','Sign opens',sign)]});
    await start('sign-stop');
    await state('sign-stop','Running');
    lab.events.openSign(back);
    lab.events.openSign(other);
    await sleep(180);
    assert.equal((await rows('sign-stop'))[0].state,'Running');
    lab.events.openSign(sign);
    assert.equal((await state('sign-stop','Stopped')).log.at(-1),'Kondisi stop · Sign opens');

    await save('blocker',[wait(6)]);
    await start('blocker');
    await state('blocker','Running');
    await save('queued-sign',[write()],{auto:true,trigger:node('sign','Sign opens',sign)});
    lab.events.openSign(sign);
    await state('queued-sign','Queued');
    // Reopening the same coordinate and side still creates a different editor.
    lab.events.openSign(sign);
    await sleep(160);
    await stop('blocker');
    assert.match((await state('queued-sign','Interrupted')).log.at(-1),/editor papan tanda/i);
    await remove('queued-sign');
    assert.equal(lab.signs.writes.length,2);

    await save('delayed-sign',[wait(1),write()],{auto:true,trigger:node('sign','Sign opens',sign)});
    lab.events.openSign(sign);
    await state('delayed-sign','Running');
    await place(sign,false);
    await place(sign,true);
    assert.equal((await state('delayed-sign','Failed')).log.at(-1),'Write on sign · editor pemicu sudah berganti atau ditutup.');
    assert.equal(lab.signs.writes.length,2);
    await remove('delayed-sign');

    await save('wrong-side',[write(back)]);
    lab.events.openSign(sign);
    await sleep(120);
    assert.match((await end(await start('wrong-side'))).log.at(-1),/sisi editor tidak cocok/);
    assert.equal(lab.signs.writes.length,2);
    lab.events.shop('good');
    await until(()=>client().currentWindow,'replacement menu');
    lab.events.closeshop();
    await until(()=>!client().currentWindow,'close replacement menu');

    await save('no-sign',[write()]);
    const missing=await end(await start('no-sign'));
    assert.equal(missing.state,'Failed');
    assert.match(missing.log.at(-1),/timeout/);
    await save('too-far',[click('101 64 2')]);
    assert.equal((await end(await start('too-far'))).state,'Failed');
    await save('obstructed',[click()]);
    lab.events.clickWall(true);
    await until(()=>client().blockAt(new Vec3(1,65,1))?.name==='stone','click obstruction');
    assert.match((await end(await start('obstructed'))).log.at(-1),/terhalang/);
    lab.events.clickWall(false);
    await until(()=>client().blockAt(new Vec3(1,65,1))?.name==='air','clear click path');
    assert.equal(lab.signs.clicks.length,1);
    await save('use-in-air',[click('','Main hand'),{...click('','Off hand'),id:'off'}]);
    await completed('use-in-air');
    await until(()=>lab.signs.releases.length===2,'item releases');
    assert.deepEqual(lab.signs.uses,[0,1]);
    assert.equal(client().usingHeldItem,false);
    assert.ok(!lab.commands.includes('/must-not-run'));
  } finally {lab.close();}
});
