'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {setTimeout:sleep}=require('node:timers/promises');
const {mkdtempSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {Session}=require('../src/session');
process.env.MACRO_LAB_PORT='0';
process.env.MACRO_LAB_DB=join(mkdtempSync(join(tmpdir(),'botmc-last-')),'test.sqlite');
const {startLab}=require('./macro-lab.cjs');
const node=(id,type,config={})=>({id,type,config});
const mine=target=>node('mine','Left click once',{target,reach:4});
const walk=(x,z,opts={})=>node('walk','Walk to',{x,y:64,z,tolerance:.5,timeout:6,...opts});
const inventory=(slot,destination,click,item='dirt')=>node('use','Use inventory',{slot,destination,click,item});
const enable=(foodItem='apple')=>node('eat','Enable auto eat',{food:14,foodItem});
const disable=node('disable','Disable auto eat');

test('final actions exercise packet clicks, direct walking, and session auto eat',async()=>{
  const lab=await startLab({physicsEnabled:true});
  try {
    const client=()=>lab.instance.session.bot;
    async function api(body) {
      const result=await lab.api(body);
      assert.equal(result.status,200,JSON.stringify(result));
      return result;
    }
    async function until(get,label) {
      for(let i=0;i<200;i++) {
        const result=await get();
        if(result) return result;
        await sleep(25);
      }
      assert.fail(label+' · '+JSON.stringify((await api()).runs.slice(0,4)));
    }
    const definition=(id,steps,opts={})=>({
      id,name:id,auto:false,assignment:{mode:'allAccessible',bots:[]},trigger:node('join','Join'),stops:[],steps,...opts,
    });
    const save=(id,steps,opts)=>api({id,action:'save',macro:definition(id,steps,opts)});
    const start=async id=>(await api({id,action:'test',bot:'BotMC-Lokal'})).runs[0];
    const end=id=>until(async()=> (await api()).runs.find(r=>r.id===id && r.finish),'finish '+id);
    const state=(id,wanted)=>until(async()=> (await api()).runs.find(r=>r.macro===id && r.state===wanted),id+' '+wanted);
    const completed=async id=>{
      const result=await end(await start(id));
      assert.equal(result.state,'Completed',result.log.join(' → '));
    };
    const failed=async (id,error)=>{
      const result=await end(await start(id));
      assert.equal(result.state,'Failed');
      assert.match(result.log.at(-1),error);
    };
    const stop=id=>api({id,action:'stop'});
    const slot=index=>client().inventory.slots[index];
    const equip=node('pick','Hold item',{hand:'Main hand',item:'iron_pickaxe'});

    for (const step of [mine('bad'),walk(0,2,{tolerance:0}),inventory(9,9,'Left click'),node('food','Enable auto eat',{food:20})]) {
      assert.equal((await lab.api({id:'invalid',action:'save',macro:definition('invalid',[step])})).status,400);
    }
    await until(()=>client().entity.onGround,'ground');
    await save('mine',[equip,mine('0 64 2')]);
    let offset=lab.mining.packets.length;
    await completed('mine');
    await until(()=>lab.mining.broken===1,'one block broken');
    await sleep(280);
    assert.deepEqual(lab.mining.packets.slice(offset).map(p=>p.status),[0,2]);
    lab.events.hard();
    await sleep(140);
    await save('stop-mine',[mine('0 64 2')]);
    offset=lab.mining.packets.length;
    const digging=await start('stop-mine');
    await until(()=>lab.mining.packets.slice(offset).some(p=>p.status===0),'dig start');
    await stop('stop-mine');
    assert.equal((await end(digging)).state,'Stopped');
    await until(()=>lab.mining.packets.slice(offset).some(p=>p.status===1),'dig cancel');
    assert.equal(client().targetDigBlock,null);

    lab.events.teleport(6,64,3);
    await until(()=>client().entity.position.x===6 && client().entity.onGround,'walk start');
    await save('walk',[walk(6,7)]);
    await completed('walk');
    assert.ok(Math.abs(client().entity.position.z-7)<.75);
    assert.equal(client().getControlState('forward'),false);
    await save('dimension',[walk(6,7,{world:'the_nether'})]);
    await failed('dimension',/dimensi/);
    await save('far',[walk(100,7)]);
    await failed('far',/maksimum/);
    lab.events.teleport(15.5,64,3);
    await until(()=>client().entity.position.x===15.5 && client().entity.onGround,'edge');
    await save('edge',[walk(17,3)]);
    await failed('edge',/jalur depan/);
    assert.equal(client().getControlState('forward'),false);
    lab.events.teleport(6,64,3);
    await until(()=>client().entity.position.x===6 && client().entity.onGround,'restart walk');
    await save('stop-walk',[walk(6,13)]);
    const moving=await start('stop-walk');
    await until(()=>client().getControlState('forward'),'movement active');
    await stop('stop-walk');
    assert.equal((await end(moving)).state,'Stopped');
    assert.equal(client().getControlState('forward'),false);

    lab.events.stock({9:['dirt',5],12:['stone',6],36:['apple',3]});
    await until(()=>slot(9)?.count===5,'stock');
    await save('split',[inventory(9,10,'Right click')]);
    await completed('split');
    assert.equal(slot(9).count,4);
    assert.equal(slot(10).count,1);
    assert.equal(client().inventory.selectedItem,null);
    await save('move-all',[inventory(9,11,'Left click')]);
    await completed('move-all');
    assert.equal(slot(9),null);
    assert.equal(slot(11).count,4);
    await save('shift',[inventory(12,undefined,'Shift click','stone')]);
    await completed('shift');
    assert.ok(client().inventory.slots.slice(36,45).some(item=>item?.name==='stone' && item.count===6));
    await save('wrong-item',[inventory(10,13,'Left click','apple')]);
    await failed('wrong-item',/item slot sumber/);
    await save('occupied',[inventory(10,11,'Left click')]);
    await failed('occupied',/harus kosong/);
    await save('interrupted-pickup',[inventory(11,13,'Left click')]);
    const moved=lab.inventoryPackets.moves.length;
    const pickup=await start('interrupted-pickup');
    await until(()=>lab.inventoryPackets.moves.length>moved,'pickup sent');
    await stop('interrupted-pickup');
    assert.equal((await end(pickup)).state,'Stopped');
    await until(()=>!client().inventory.selectedItem && slot(11)?.count===4,'cursor restored');
    assert.equal(slot(13),null);

    await save('bad-food',[enable('pufferfish')]);
    await failed('bad-food',/makanan yang didukung/);
    await save('enable',[enable()]);
    lab.events.feeding(16);
    await until(()=>client().food===16,'food above threshold');
    await completed('enable');
    await sleep(500);
    assert.equal(lab.inventoryPackets.meals.length,0);
    lab.events.feeding(10);
    await until(()=>lab.inventoryPackets.meals.length===1 && client().food===20,'auto meal');
    assert.equal(slot(36).count,2);
    await save('disable',[disable]);
    await completed('disable');
    lab.events.feeding(10);
    await until(()=>client().food===10,'disabled hungry bot');
    await sleep(1700);
    assert.equal(lab.inventoryPackets.meals.length,1);
    const session=lab.instance.session;
    session.inst=lab.instance;
    lab.events.feeding(18);
    await until(()=>client().food===18,'food reset');
    await completed('enable');
    await Session.prototype.setManual.call(session,true);
    lab.events.feeding(10);
    await sleep(700);
    assert.equal(lab.inventoryPackets.meals.length,1,'auto eat pauses for a human controller');
    await Session.prototype.setManual.call(session,false);
    await until(()=>lab.inventoryPackets.meals.length===2,'auto eat resumes after handoff');
    await lab.events.rejoin();
    lab.events.stock({36:['apple',2]});
    lab.events.feeding(10);
    await sleep(500);
    assert.equal(lab.inventoryPackets.meals.length,2,'policy does not bleed into a new login');
  } finally {lab.close();}
});
