'use strict';
const {join}=require('node:path');
const {mkdtempSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {setTimeout:sleep}=require('node:timers/promises');
const assert=require('node:assert/strict');
process.env.MACRO_LAB_DB=join(mkdtempSync(join(tmpdir(),'botmc-soak-')),'test.sqlite');
process.env.MACRO_LAB_PORT='0';
const {startLab}=require('./macro-lab.cjs');
(async()=>{
 const lab=await startLab({twoBots:true,physicsEnabled:true});
 try {
  const def=(await lab.api()).macros.find(m=>m.id==='mining-shop-turns');
  def.auto=true;
  def.trigger={id:'tick',type:'Timer',config:{seconds:6}};
  const lease=def.steps[0];
  lease.body.splice(0,1,{id:'equip',type:'Hold item',config:{hand:'Main hand',item:'iron_pickaxe'}},
     {id:'dig',type:'Left click once',config:{target:'0 64 2',reach:4}},
     {id:'rest',type:'Wait',config:{seconds:1}});
  const saved=await lab.api({action:'save',id:def.id,macro:def});
  assert.equal(saved.status,200,saved.error);
  const start=Date.now();
  const done=new Map();
  for(let i=0;i<60;i++){
    await sleep(5000);
    const runs=(await lab.api()).runs.filter(r=>r.macro===def.id);
    for(const row of runs.filter(r=>r.finish)) {
      if(row.state!=='Completed') throw Error(JSON.stringify(row));
      done.set(row.id,row.bot);
    }
    if(i%6===5) console.log(Math.round((Date.now()-start)/1000),'seconds',done.size,'completed',lab.mining.broken,'broken',lab.shop.sales.length,'sales',Math.round(process.memoryUsage().heapUsed/1048576),'MB');
  }
  assert.ok(done.size>=90);
  assert.equal(new Set(done.values()).size,2);
  assert.ok(lab.shop.sales.every(s=>s.count===1));
  assert.ok(Math.abs(lab.shop.sales.length-done.size)<=1);
  assert.equal(lab.shop.clicks.length,lab.shop.sales.length);
  console.log('PASS two bots with server-confirmed mining, serialized shop transactions and no manual control');
 }finally{lab.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
