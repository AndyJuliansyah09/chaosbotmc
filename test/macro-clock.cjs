'use strict';
const test=require('node:test');
const {EventEmitter}=require('node:events');
const {setImmediate:turn}=require('node:timers/promises');
const assert=require('node:assert/strict');
const {Vec3}=require('vec3');
const {createMacros}=require('../src/macros');
test('8 simulated hours of two-bot timers, full bags and a midnight schedule',async t=>{
 const now=Date.parse('2026-12-14T19:00:00+07:00');
 t.mock.timers.enable({apis:['Date','setInterval'],now});
 function fixture(name) {
   const inv=Object.assign(new EventEmitter(),{slots:[null],inventoryStart:0,inventoryEnd:1,items(){return this.slots.filter(Boolean)}});
   const bot=Object.assign(new EventEmitter(),{entity:{position:new Vec3(0,64,0)},health:20,inventory:inv,game:{dimension:'overworld'}});
   const counts={};
   return {name,counts,session:{booted:true,bot},chatCooldownRemaining:()=>0,
      sendChat(text){counts[text]=(counts[text]||0)+1;return {ok:true}}};
 }
 const list=[fixture('first'),fixture('second')];
 const runner=createMacros({file:':memory:',manager:{list},members:{owns:a=>a.id==='group'},interval:1000});
 try{
   function save(id,type,config){
    runner.mutate('group',{id,action:'save',macro:{id,name:id,auto:true,assignment:{mode:'allAccessible',bots:[]},
     trigger:{id:'when',type,config},stops:[],steps:[{id:'say',type:'Chat',config:{text:id}}]}});
   }
   save('timer','Timer',{seconds:30});
   save('midnight','Schedule',{time:'00:00',zone:'Asia/Jakarta'});
   save('full','Inventory full',{capacity:'No empty slot',cooldown:30});
   const initial=list.map(({session:{bot}})=>bot.eventNames().map(event=>[event,bot.listenerCount(event)]));
   for(let sec=0;sec<=28800;sec++){
     if(sec%120===20 || sec%120===35) for(const instance of list) instance.session.bot.inventory.slots[0]=sec%120===20?{name:'dirt',count:64}:null;
     t.mock.timers.tick(1000);
     await turn();
   }
   const final=list.map(({session:{bot}})=>bot.eventNames().map(event=>[event,bot.listenerCount(event)]));
   assert.deepEqual(initial,final);
   assert.equal(runner.list('group').runs.length,100);
   assert.ok(runner.list('group').runs.every(r=>r.state==='Completed'));
   for(const instance of list)assert.deepEqual(instance.counts,{timer:960,midnight:1,full:240});
   console.log('PASS simulated time, no duplicate midnight, stable listeners',JSON.stringify(list.map(b=>b.counts)));
 }finally{runner.close()}
});
