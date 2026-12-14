'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {setTimeout:sleep} = require('node:timers/promises');
const {mkdtempSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {performance} = require('node:perf_hooks');
const {Session} = require('../src/session');
process.env.MACRO_LAB_PORT = '0';
process.env.MACRO_LAB_DB = join(mkdtempSync(join(tmpdir(),'botmc-inventory-actions-')),'test.sqlite');
const {startLab} = require('./macro-lab.cjs');

const node=(id,type,config={})=>({id,type,config});
const hold=(hand='Off hand',maxHold=10)=>node('hold','Hold right click',{hand,maxHold});
const release=node('release','Release right click');
const drop=(item,amount)=>node('drop','Drop',{item,amount});
const dropAll=(dropMode,item)=>node('all','Drop all',{dropMode,item});
const swap=(item)=>node('swap','Swap hands',{item});
const wait=seconds=>node('wait','Wait',{seconds});

test('guarded right click, hand swaps and inventory drops through real Minecraft packets',async ()=>{
  const lab=await startLab();
  try {
    const client=()=>lab.instance.session.bot;
    const packets=lab.inventoryPackets;
    const use=lab.signs;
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
      assert.fail(label+' · '+JSON.stringify((await api()).runs.slice(0,6)));
    }
    const make=(id,steps,opts={})=>({
      id,name:id,auto:false,assignment:{mode:'allAccessible',bots:[]},trigger:node('join','Join'),stops:[],steps,...opts,
    });
    const save=(id,steps,opts)=>api({id,action:'save',macro:make(id,steps,opts)});
    const start=async id=>(await api({id,action:'test',bot:'BotMC-Lokal'})).runs[0];
    const end=id=>until(async()=> (await api()).runs.find(r=>r.id===id && r.finish),'run '+id);
    const completed=async id=>{
      const result=await end(await start(id));
      assert.equal(result.state,'Completed',result.log.join(' → '));
      return result;
    };
    const stack=slot=>client().inventory.slots[slot];
    const empty=count=>[null,0].includes(count);
    async function stock(slots) {
      lab.events.stock(slots);
      await until(()=>Object.entries(slots).every(([slot,[name,count]])=>
        stack(slot)?.name===name && stack(slot).count===count),'inventory sync');
    }
    for (const step of [hold('Invalid hand'),hold('Main hand',61),drop('dirt',65),drop('dirt',1.5),
      swap('bad item'),dropAll('Unknown','dirt'),dropAll('Matching item','')]) {
      assert.equal((await lab.api({id:'invalid',action:'save',macro:make('invalid',[step])})).status,400);
    }

    const firstStock={5:['iron_helmet',1],9:['dirt',3],10:['dirt',5],11:['stone',4],36:['apple',2],45:['shield',1]};
    await stock(firstStock);
    await save('swap',[swap('Minecraft:Apple')]);
    await completed('swap');
    assert.equal(stack(36).name,'shield');
    assert.equal(stack(45).name,'apple');
    assert.equal(packets.swaps.length,1);
    await save('wrong-hand',[swap('stone')]);
    assert.match((await end(await start('wrong-hand'))).log.at(-1),/tangan utama tidak cocok/);
    assert.equal(packets.swaps.length,1);
    lab.events.ignoreSwap(true);
    await save('no-swap-ack',[swap('shield')]);
    assert.match((await end(await start('no-swap-ack'))).log.at(-1),/belum dikonfirmasi/);
    assert.equal(packets.swaps.length,2,'unconfirmed swap is never retried');
    lab.events.ignoreSwap(false);

    await save('drop',[drop('minecraft:dirt',4)]);
    await completed('drop');
    assert.deepEqual(packets.drops.map(({slot,count})=>[slot,count]),[[9,3],[10,1]]);
    assert.equal(stack(10).count,4);
    assert.equal(stack(11).count,4);
    await save('insufficient',[drop('dirt',5)]);
    assert.match((await end(await start('insufficient'))).log.at(-1),/tidak mencukupi/);
    assert.equal(packets.drops.length,2);
    await save('matching',[dropAll('Matching item','dirt')]);
    await completed('matching');
    assert.equal(stack(10),null);
    assert.equal(stack(11).count,4);
    lab.events.ignoreDrop(true);
    await save('rejected-drop',[drop('stone',1)]);
    const denied=await end(await start('rejected-drop'));
    assert.equal(denied.state,'Failed');
    assert.match(denied.log.at(-1),/hasil drop berbeda/);
    assert.equal(stack(11).count,4);
    lab.events.ignoreDrop(false);

    const changed=packets.drops.length;
    await stock(firstStock);
    lab.events.replaceAfterDrop(10,['emerald',5]);
    await save('changed',[drop('dirt',4)]);
    const replaced=await end(await start('changed'));
    assert.equal(replaced.state,'Failed');
    assert.match(replaced.log.join(' → '),/isi slot berubah/);
    assert.equal(packets.drops.length,changed+1);
    assert.equal(stack(10).name,'emerald');

    lab.events.shop('good');
    await until(()=>client().currentWindow,'shop open');
    await save('open-shop',[dropAll('All inventory')]);
    assert.match((await end(await start('open-shop'))).log.at(-1),/tutup menu/);
    assert.equal(packets.drops.length,changed+1);
    lab.events.closeshop();
    await until(()=>!client().currentWindow,'shop closed');
    await save('hotbar-wait',[drop('apple',2)]);
    await stock(firstStock);
    client().lastDigTime=performance.now();
    const waiting=await start('hotbar-wait');
    lab.events.shop('good');
    await until(()=>client().currentWindow,'menu opened during hotbar delay');
    assert.match((await end(waiting)).log.at(-1),/tutup menu/);
    assert.equal(packets.drops.length,changed+1,'no delayed packet can drop a chest slot');
    lab.events.closeshop();
    await until(()=>!client().currentWindow,'menu closed after hotbar delay');
    const countBeforeAll=packets.drops.length;
    await save('all',[dropAll('All inventory')]);
    await completed('all');
    assert.deepEqual(packets.drops.slice(countBeforeAll).map(p=>p.slot),[9,10,11,36]);
    assert.equal(stack(5).name,'iron_helmet');
    assert.equal(stack(45).name,'shield');
    assert.ok(empty(stack(36)?.count ?? null));

    await stock({9:['dirt',25],36:['apple',2],45:['shield',1]});
    await save('stop-drop',[drop('dirt',18)]);
    const dropOffset=packets.drops.length;
    const dropping=await start('stop-drop');
    await until(()=>packets.drops.length>dropOffset,'first drop sent');
    await api({id:'stop-drop',action:'stop'});
    assert.equal((await end(dropping)).state,'Stopped');
    const afterStop=packets.drops.length;
    await sleep(250);
    assert.equal(packets.drops.length,afterStop);
    assert.ok(afterStop-dropOffset<18,'Stop prevents remaining packets');

    let uses=use.uses.length, releases=use.releases.length;
    await save('hold-release',[hold(),wait(1),release]);
    await completed('hold-release');
    await until(()=>use.releases.length===releases+1,'explicit release packet');
    assert.deepEqual(use.uses.slice(uses),[1]);
    assert.equal(client().usingHeldItem,false);

    uses=use.uses.length; releases=use.releases.length;
    await save('expires',[hold('Main hand',1),wait(2)]);
    const expires=await start('expires');
    await until(()=>use.releases.length===releases+1,'timer release packet');
    assert.equal((await api()).runs.find(r=>r.id===expires).state,'Running');
    assert.equal((await end(expires)).state,'Completed');
    assert.deepEqual(use.uses.slice(uses),[0]);
    assert.equal(client().usingHeldItem,false);

    await save('interrupt',[hold('Main hand'),wait(6)]);
    for (const reason of ['dashboard','menu','manual','disconnect']) {
      uses=use.uses.length; releases=use.releases.length;
      const old=client();
      const active=await start('interrupt');
      await until(()=>use.uses.length===uses+1,'use before '+reason);
      if (reason==='dashboard') await api({id:'interrupt',action:'stop'});
      if (reason==='menu') lab.events.shop('good');
      if (reason==='manual') {
        const session=lab.instance.session;
        session.inst=lab.instance;
        await Session.prototype.setManual.call(session,true);
        await Session.prototype.setManual.call(session,false);
      }
      if (reason==='disconnect') await lab.events.rejoin();
      assert.equal((await end(active)).state,'Stopped');
      assert.equal(old.usingHeldItem,false);
      if (reason!=='disconnect') await until(()=>use.releases.length===releases+1,'release '+reason);
      if (reason==='menu') {
        lab.events.closeshop();
        await until(()=>!client().currentWindow,'menu closed');
      }
    }

    releases=use.releases.length;
    client().activateItem();
    await save('unowned',[release]);
    await completed('unowned');
    assert.equal(client().usingHeldItem,true,'release does not take another controller’s input');
    assert.equal(use.releases.length,releases);
    client().deactivateItem();

    await stock({9:['dirt',2],36:['apple',1]});
    await save('auto-drop',[drop('dirt',2)],{auto:true,trigger:node('player','Player joins',{player:'Visitor'})});
    await lab.events.player();
    const auto=await until(async()=> (await api()).runs.find(r=>r.macro==='auto-drop' && r.finish),'auto drop');
    assert.equal(auto.state,'Completed',auto.log.join(' → '));
    assert.equal(auto.mode,'Auto');
    assert.equal(stack(9),null);
    assert.equal(stack(36).name,'apple');
  } finally {lab.close();}
});
