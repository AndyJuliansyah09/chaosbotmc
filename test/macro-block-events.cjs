'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {setTimeout:sleep} = require('node:timers/promises');
const {mkdtempSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {Vec3} = require('vec3');
process.env.MACRO_LAB_PORT = '0';
process.env.MACRO_LAB_DB = join(mkdtempSync(join(tmpdir(),'botmc-block-events-')),'test.sqlite');
const {startLab} = require('./macro-lab.cjs');

const node=(id,type,config={})=>({id,type,config});
const near=new Vec3(2,64,2), second=new Vec3(3,64,2), far=new Vec3(13,64,12);
const filter={block:' Minecraft:Stone ',radius:5};

test('Block broken only fires for observed server removals in the selected radius',async ()=>{
  const lab=await startLab();
  try {
    const client=lab.instance.session.bot;
    async function api(body) {
      const result=await lab.api(body);
      assert.equal(result.status,200,JSON.stringify(result));
      return result;
    }
    async function until(get,label) {
      for (let i=0;i<180;i++) {
        const result=await get();
        if(result) return result;
        await sleep(25);
      }
      assert.fail(label+' · '+JSON.stringify((await api()).runs.slice(0,6)));
    }
    const rows=async id=>(await api()).runs.filter(r=>r.macro===id);
    const state=(id,wanted)=>until(async()=> (await rows(id)).find(r=>r.state===wanted),id+' '+wanted);
    const save=(id,steps,options={})=>api({id,action:'save',macro:{
      id,name:id,auto:false,assignment:{mode:'allAccessible',bots:[]},trigger:node('join','Join'),stops:[],steps,...options,
    }});
    const at=(pos,name)=>until(()=>client.blockAt(pos)?.name===name,'block '+name);
    async function change(pos,name) {
      lab.events.changeBlock(pos,name);
      await at(pos,name);
    }
    await change(near,'stone');
    await change(far,'stone');
    const invalid={id:'invalid',name:'Invalid',assignment:{mode:'allAccessible',bots:[]},auto:true,steps:[],stops:[],
      trigger:node('invalid','Block broken',{block:'bad id',radius:5})};
    assert.equal((await lab.api({id:invalid.id,action:'save',macro:invalid})).status,400);

    await save('auto',[],{auto:true,trigger:node('trigger','Block broken',filter)});
    await save('stop',[node('wait','Wait',{seconds:7}),node('send','Chat',{text:'/forbidden-break'})],{
      stops:[node('stop','Block broken',filter)],
    });
    await api({id:'stop',action:'test',bot:'BotMC-Lokal'});
    await state('stop','Running');
    await change(far,'air');
    await change(near,'dirt');
    await change(near,'air');
    await change(near,'stone');
    client._updateBlockState(near,0);
    await at(near,'air');
    await sleep(200);
    assert.equal((await rows('auto')).length,0,'far, replacement, mismatched and predicted updates are ignored');
    assert.equal((await rows('stop'))[0].state,'Running');
    await change(near,'stone'); // Server rejects the prediction and restores the block.
    client._updateBlockState(near,0);
    await at(near,'air');
    // A server update can confirm a prediction even when the client's old block is already air.
    lab.events.changeBlock(near,'air');
    const automatic=await state('auto','Completed');
    assert.equal(automatic.mode,'Auto');
    assert.equal((await state('stop','Stopped')).log.at(-1),'Kondisi stop · Block broken');
    lab.events.changeBlock(near,'air');
    await sleep(220);
    assert.equal((await rows('auto')).length,1,'confirming the same removal twice fires only once');

    await change(near,'stone');
    await change(second,'stone');
    lab.events.multiBlocks([[2,64,2,'air'],[3,64,2,'air']]);
    await at(near,'air');
    await at(second,'air');
    await until(async()=> (await rows('auto')).filter(r=>r.state==='Completed').length===2,'one trigger per batch');
    lab.events.multiBlocks([[2,64,2,'stone'],[2,64,2,'air']]);
    await sleep(200);
    assert.equal((await rows('auto')).length,2,'an intermediate entry in a batch is not a real prior block');

    await change(near,'stone');
    lab.events.unloadBlocks();
    await until(()=>!client.blockAt(near),'unloaded chunk');
    await sleep(200);
    assert.equal((await rows('auto')).length,2,'chunk unloading does not mean blocks broke');
    assert.ok(!lab.commands.includes('/forbidden-break'));
  } finally {lab.close();}
});
