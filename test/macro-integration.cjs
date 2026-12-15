'use strict';
delete process.env.BOTMC_BACKEND_TOKEN;
const assert = require('node:assert/strict');
const {EventEmitter,once} = require('node:events');
const {setTimeout: sleep} = require('node:timers/promises');
const {mkdtempSync} = require('node:fs');
const path = require('node:path');
const protocol = require('minecraft-protocol');
const mineflayer = require('mineflayer');
const {BotInstance} = require('../src/manager');
const {startWeb} = require('../src/web');
const version = '1.20.1';
const data = require('minecraft-data')(version);
const file = path.join(mkdtempSync(path.join(require('node:os').tmpdir(),'botmc-macro-')),'test.sqlite');
const fixture = protocol.createServer({version,host:'127.0.0.1',port:0,'online-mode':false});
let client,bot,dashboard;
const received = [];
fixture.on('playerJoin', connection => {
  client = connection;
  connection.write('login',{...data.loginPacket,entityId:connection.id,gameMode:1,previousGameMode:-1,maxPlayers:4,viewDistance:3,simulationDistance:3});
  connection.write('position',{x:0,y:64,z:0,yaw:0,pitch:0,flags:0,teleportId:1});
  connection.write('update_health',{health:20,food:20,foodSaturation:5});
  connection.on('chat_command',packet => received.push('/'+packet.command));
  connection.on('chat_message',packet => received.push(packet.message));
});
async function until(fn, description) {
  for (let i=0;i<120;i++) {
    const result = await fn();
    if (result) return result;
    await sleep(50);
  }
  throw Error('Timeout · '+description);
}
const actors = Object.fromEntries(['owner','other'].map(id=>[id,{id,menu:'member',revision:0}]));
let instance;
async function start() {
  dashboard = startWeb({macroFile:file,cfg:{dashboard:{host:'127.0.0.1',port:0,password:'fixture-only'}},
    manager:{list:[instance]},hub:new EventEmitter(),store:{setDisasterWhitelist(){}},
    members:{settings:{enabled:true,publicUrl:'https://fixture.invalid',accounts:[]},account:id=>actors[id],
      owns:(actor,bot)=>actor.id===bot.cfg.owner,setOnlinePlayers(){},redeem:async token=>actors[token],
      list:actor=>actor.id===instance.cfg.owner?[instance]:[]}});
  await once(dashboard,'listening');
  const url = 'http://127.0.0.1:'+dashboard.address().port;
  assert.equal((await fetch(url+'/api/member/macros')).status,401);
  async function login(id) {
    const result=await fetch(url+'/api/member-login',{method:'POST',headers:{'x-requested-with':'dash','content-type':'application/json'},body:JSON.stringify({token:id})});
    assert.equal(result.status,200);
    const cookie=result.headers.get('set-cookie').split(';')[0];
    return async body=>{
      const response=await fetch(url+'/api/member/macros',{method:body?'POST':'GET',headers:{cookie,'x-requested-with':'dash','content-type':'application/json'},body:body?JSON.stringify(body):undefined});
      return {status:response.status,...await response.json()};
    };
  }
  return {owner:await login('owner'),other:await login('other')};
}
(async()=>{
  if (!fixture.socketServer.listening) await once(fixture,'listening');
  bot=mineflayer.createBot({host:'127.0.0.1',port:fixture.socketServer.address().port,version,username:'MacroFixture',auth:'offline',physicsEnabled:false});
  await once(bot,'spawn');
  instance=Object.assign(Object.create(BotInstance.prototype),{cfg:{name:'fixture',owner:'owner'},session:{bot,booted:true,redactPassword:String},
    state:'survival',lastChatSend:0,chatBuf:[],store:{logEvent(){}}});
  let {owner,other}=await start();
  const node=(id,type,config)=>({id,type,config});
  const macro={id:'sale',name:'Sell when full',assignment:{mode:'explicit',bots:['fixture']},auto:false,
    trigger:node('full','Inventory full',{capacity:'No empty slot',cooldown:60,fireAlreadyFull:true}),stops:[],
    steps:[node('wait','Wait',{seconds:1}),node('chat','Chat',{text:'/sell all'})]};
  const save=await owner({id:macro.id,action:'save',macro});
  assert.equal(save.status,200,JSON.stringify(save));
  assert.equal((await other()).macros.length,0);
  assert.equal((await other({action:'items',bot:'fixture'})).status,400);
  assert.equal((await owner({action:'items',bot:'fixture'})).status,200);
  assert.equal((await other({action:'test',id:macro.id,bot:'fixture'})).status,400);
  assert.equal((await other({action:'save',id:macro.id,macro})).status,400);
  assert.deepEqual((await owner({action:'dry',id:macro.id,macro})).trace,['Wait','Chat']);
  assert.equal(received.length,0);
  const test=await owner({id:macro.id,action:'test',bot:'fixture'});
  assert.equal(test.status,200,JSON.stringify(test));
  assert.equal((await owner({id:macro.id,action:'test',bot:'fixture'})).status,200);
  await until(async()=>(await owner()).runs.some(run=>run.state==='Queued'),'queued');
  await owner({id:macro.id,action:'stop'});
  await until(async()=>(await owner()).runs.filter(run=>run.state==='Stopped').length===2,'stop');
  assert.equal(received.length,0);
  const armed=await owner({id:macro.id,action:'save',macro:{...save.macro,auto:true}});
  assert.equal(armed.status,200,JSON.stringify(armed));
  const empty={present:false};
  const stack={present:true,itemId:data.itemsByName.dirt.id,itemCount:64,nbtData:undefined};
  const inventory=Array.from({length:46},(_,i)=>i>=9&&i<=44?stack:empty);
  client.write('window_items',{windowId:0,stateId:1,items:inventory,carriedItem:empty});
  await until(()=>received.includes('/sell all'),'real Minecraft command');
  await until(async()=>(await owner()).runs.some(run=>run.mode==='Auto'&&run.state==='Completed'),'Auto completion');
  client.write('window_items',{windowId:0,stateId:2,items:inventory.map((v,i)=>i===9?empty:v),carriedItem:empty});
  await sleep(500);
  client.write('window_items',{windowId:0,stateId:3,items:inventory,carriedItem:empty});
  await sleep(1500);
  assert.deepEqual(received,['/sell all']);
  await new Promise(resolve=>dashboard.close(resolve));
  ({owner}=await start());
  assert.equal((await owner()).macros[0].version,2);
  await sleep(1600);
  assert.deepEqual(received,['/sell all'],'Restart must not replay a full inventory');
  assert.ok((await owner()).runs.some(run=>run.state==='Completed'));
  assert.equal((await owner({id:macro.id,action:'save',macro})).status,400);
  console.log('PASS fixture: real /sell all, Auto inventory, cooldown, queue, stop, dry run, owner ACL, SQLite restart, stale version');
})().catch(error=>{console.error(error); process.exitCode=1;}).finally(()=>{
  dashboard?.close();
  bot?.quit();
  fixture.close();
});
