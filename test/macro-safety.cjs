'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const {setTimeout:sleep, setImmediate:turn} = require('node:timers/promises');
const {Vec3} = require('vec3');
const {createMacros} = require('../src/macros');
const {createGuiRun} = require('../src/macro-gui');
const {Session} = require('../src/session');
const {DatabaseSync} = require('node:sqlite');
const {mkdtempSync,unlinkSync,rmdirSync} = require('node:fs');
const {join} = require('node:path');
const {tmpdir} = require('node:os');

const node = (id,type,config = {}) => ({id,type,config});
const chat = text => node('send','Chat',{text});
const wait = node('wait','Wait',{seconds:30});
const variable = (name,value) => node(name,'Set variable',{source:'Manual',valueType:'Text',name,value});
const trigger = node('trigger','Chat message',{contains:'hello',sender:'Visitor'});
const fromChat = node('said','Set variable',{source:'Trigger chat',valueType:'Text',name:'said'});

function fixture(t,file=':memory:') {
  const inventory = Object.assign(new EventEmitter(),{
    inventoryStart:0,inventoryEnd:2,slots:[null,null],items() { return this.slots.filter(Boolean); },
  });
  const client = Object.assign(new EventEmitter(),{
    entity:{position:new Vec3(0,64,0)},entities:{},health:20,inventory,game:{dimension:'overworld'},
    players:{Visitor:{uuid:'one',username:'Visitor'},Visitor2:{uuid:'two',username:'Visitor2'}},
  });
  const session = {bot:client,booted:true};
  const sent = [];
  const bot = {name:'Local',session,owner:'member',chatCooldownRemaining:()=>0,
    sendChat(text) { sent.push(text); return {ok:true}; }};
  const runner = createMacros({file,interval:10,manager:{list:[bot]},
    members:{owns:(actor,b)=>actor.id===b.owner}});
  t.after(async()=>{runner.close(); await turn();});
  const action = (action,id,data={}) => runner.mutate('member',{action,id,...data});
  const save = (id,steps,options={}) => action('save',id,{macro:{
    id,name:id,assignment:{mode:'allAccessible',bots:[]},trigger:node('join','Join'),stops:[],steps,...options,
  }}).macro;
  const runs = () => runner.list('member').runs;
  const run = id => action('run',id).runs[0];
  const stop = id => action('stop',id);
  const event = (text,uuid='one') => client.emit('messagestr',text,'chat',{},uuid);
  return {save,action,run,stop,runs,sent,client,session,inventory,bot,event,runner};
}

test('critical hunger releases an uninterrupted action and logs missing food',async t=>{
  const {client,run,runs,save,session,sent}=fixture(t);
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  client.food=4;
  session.macroAutoEat={owner:'member',enabled:true,food:14};
  save('long',[wait,chat('/unexpected')]);
  run('long');
  await sleep(50);
  t.mock.timers.tick(16000);
  await sleep(50);
  assert.equal(runs()[0].state,'Stopped');
  assert.match(runs()[0].log.at(-1),/lapar kritis/);
  assert.match(session.macroAutoEat.status,/habis/);
  assert.deepEqual(sent,[]);
});

test('a full bag during cooldown is handled once the cooldown expires',async t=>{
  const {save,inventory,sent}=fixture(t);
  save('full-retry',[chat('full')],{auto:true,trigger:node('bag','Inventory full',{cooldown:.25})});
  inventory.slots.fill({name:'stone',count:64});
  await sleep(55);
  inventory.slots.fill(null);
  await sleep(55);
  inventory.slots.fill({name:'stone',count:64});
  await sleep(60);
  assert.deepEqual(sent,['full']);
  await sleep(240);
  assert.deepEqual(sent,['full','full']);
});

test('a closed trigger menu cancels the first action after a delay',async t=>{
  const {client,save,sent,runs}=fixture(t);
  save('menu-wait',[node('pause','Wait',{seconds:1}),chat('/sell')],{
    auto:true,trigger:node('open','Window opens',{title:'Shop'}),
  });
  client.currentWindow={title:'Shop'};
  client.emit('windowOpen',client.currentWindow);
  client.currentWindow={title:'Shop'};
  await sleep(1100);
  assert.deepEqual(sent,[]);
  assert.equal(runs()[0].state,'Stopped');
});

test('saving a revision cancels previous running and pending instructions',async t=>{
  const {save,run,runs,sent}=fixture(t);
  const first=save('edit',[wait,chat('/old')]);
  run('edit');
  run('edit');
  save('edit',[chat('/new')],{version:first.version});
  await turn();
  assert.ok(runs().every(r=>r.finish && ['Stopped','Interrupted'].includes(r.state)));
  run('edit');
  await turn();
  assert.deepEqual(sent,['/new']);
});

for (const change of ['death','dimension','manual','end']) {
  test(change+' invalidates the previous queue even after control returns',async t=>{
    const {save,run,runs,sent,client,session,stop}=fixture(t);
    save('busy',[wait]);
    save('stale',[chat('/stale')]);
    save('after',[chat('/after')],{auto:true,trigger:node('when','Death')});
    run('busy');
    run('stale');
    if (change==='death') {
      client.health=0;
      client.emit('death');
      client.health=20;
      client.emit('spawn');
    } else if (change==='dimension') {
      client.game.dimension='the_nether';
      client.emit('game');
    } else if (change==='manual') {
      session.manual=true;
      await sleep(35);
      session.manual=false;
    } else client.emit('end');
    stop('busy');
    await sleep(35);
    assert.deepEqual(sent,change==='death'?['/after']:[]);
    assert.equal(runs().find(r=>r.macro==='stale').state,'Interrupted');
  });
}

test('manual control suppresses new events, including a short takeover',async t=>{
  const {save,run,runs,sent,session,event}=fixture(t);
  save('busy',[wait]);
  save('auto',[chat('/unexpected')],{trigger,auto:true});
  run('busy');
  session.inst={setState(){}};
  await Session.prototype.setManual.call(session,true);
  event('hello');
  await Session.prototype.setManual.call(session,false);
  await turn();
  assert.equal(runs().find(r=>r.macro==='busy').state,'Stopped');
  assert.deepEqual(sent,[]);
  assert.equal(runs().length,1);
});

test('stale full-inventory trigger cannot sell after the bag empties',async t=>{
  const {save,run,stop,runs,inventory,sent}=fixture(t);
  save('busy',[wait]);
  run('busy');
  save('sell',[chat('/sell')],{auto:true,trigger:node('bag','Inventory full')});
  inventory.slots.fill({name:'stone',count:64,stackSize:64});
  await sleep(35);
  assert.equal(runs()[0].state,'Queued');
  inventory.slots[1]=null;
  stop('busy');
  await turn();
  assert.deepEqual(sent,[]);
  assert.equal(runs().find(r=>r.macro==='sell').state,'Interrupted');
});

test('a sale rechecks the bag after the chat cooldown and ignores sparse slots',async t=>{
  const {save,inventory,bot,runs,sent}=fixture(t);
  const stack={name:'stone',count:64,stackSize:64};
  inventory.slots=new Array(2);
  inventory.slots[0]=stack;
  save('sell',[chat('/sell')],{trigger:node('full','Inventory full'),auto:true});
  await sleep(35);
  assert.equal(runs().length,0);
  let delayed=false;
  bot.chatCooldownRemaining=()=>{
    if (delayed) return 0;
    delayed=true;
    inventory.slots[1]=null;
    return 15;
  };
  inventory.slots[1]=stack;
  await sleep(70);
  assert.equal(runs()[0].state,'Stopped');
  assert.deepEqual(sent,[]);
});

test('a cross-dimension respawn preserves the death trigger only',async t=>{
  const {save,client,sent}=fixture(t);
  save('after',[chat('respawn')],{auto:true,trigger:node('death','Death')});
  client.health=0;
  client.emit('death');
  client.game.dimension='the_nether';
  client.emit('game');
  client.health=20;
  client.emit('spawn');
  await sleep(35);
  assert.deepEqual(sent,['respawn']);
});

test('durability protection cancels a held dig when its tool is replaced',async t=>{
  const {save,run,runs,client}=fixture(t);
  client.heldItem={name:'iron_pickaxe',maxDurability:250,durabilityUsed:1};
  const stone={name:'stone',position:new Vec3(0,64,1),stateId:1};
  client.blockAtCursor=client.blockAt=()=>stone;
  client.canDigBlock=()=>true;
  let cancel;
  client.dig=block=>new Promise((resolve,reject)=>{
    client.targetDigBlock=block;
    cancel=()=>reject(Error('Digging aborted'));
  });
  client.stopDigging=()=>{client.targetDigBlock=null;cancel();};
  save('mine',[node('dig','Hold left click',{maxHold:10}),wait],{stops:[
    node('tool','Tool durability',{hand:'Main hand',item:'iron_pickaxe',remaining:4}),
  ]});
  run('mine');
  await turn();
  assert.equal(client.targetDigBlock,stone);
  client.heldItem={name:'dirt'};
  client.emit('heldItemChanged');
  await turn();
  assert.equal(client.targetDigBlock,null);
  assert.equal(runs()[0].state,'Stopped');
  assert.match(runs()[0].log.at(-1),/diganti/);
});

test('sender identity is exact and chat data stays text through variable copies',async t=>{
  const {save,event,sent,runs}=fixture(t);
  save('reply',[fromChat,chat('Seen {{said}}')],{trigger,auto:true});
  event('hello','two');
  await turn();
  assert.deepEqual(sent,[]);
  event('hello');
  await turn();
  assert.deepEqual(sent,['Seen hello']);
  save('command',[fromChat,variable('copy','{{said}}'),chat('{{copy}}')],{trigger,auto:true});
  event(' /hello');
  await turn();
  assert.ok(!sent.some(text=>text.trim().startsWith('/')));
  assert.equal(runs().find(r=>r.macro==='command').state,'Failed');
});

test('preflight rejects disconnected paths and malformed values before any action',t=>{
  const {save,sent}=fixture(t);
  const bad=[{...wait,cut:true},{...wait,body:[chat('/extra')]},
    node('x','Set variable',{source:'Manual',valueType:'Text',value:'bad'}),
    node('x','Set variable',{source:'Manual',valueType:'Number',name:'n',value:'  '}),
    node('x','Set variable',{source:'Manual',valueType:'Boolean',name:'b',value:'maybe'})];
  for (const step of bad) assert.throws(()=>save('bad',[chat('/early'),step]));
  assert.throws(()=>save('bad',[wait],{trigger:node('x','Chat message',{contains:'hello',sender:{}})}));
  assert.throws(()=>save('bad',[wait],{trigger:node('x','Player joins',{player:42})}));
  assert.deepEqual(sent,[]);
});

test('variable expansion stays bounded and invalid numeric comparisons fail explicitly',async t=>{
  const {save,run,runs,sent}=fixture(t);
  save('large',[variable('a','x'.repeat(2048)),variable('b','{{a}}'.repeat(16)),chat('/too-large')]);
  run('large');
  await turn();
  assert.equal(runs()[0].state,'Failed');
  save('logic',[variable('a','abc'),{...node('if','If',{check:'A variable',variable:'a',operator:'>',operand:'5'}),yes:[],no:[chat('/wrong')]}]);
  run('logic');
  await turn();
  assert.equal(runs()[0].state,'Failed');
  assert.deepEqual(sent,[]);
});

test('after digging, a menu replacement while waiting prevents a high-slot click',async()=>{
  const window={title:'Shop',inventoryStart:54,slots:[]};
  window.slots[40]={name:'emerald'};
  const client=Object.assign(new EventEmitter(),{currentWindow:window,lastDigTime:performance.now(),QUICK_BAR_START:36});
  let clicks=0;
  client.clickWindow=async()=>{clicks++;client.emit('windowClose',window);};
  const gui=createGuiRun(client,new AbortController().signal,()=>{},()=>{},window);
  try {
    const action=gui.use({title:'Shop',slot:40,item:'emerald',click:'Left click',timeout:1});
    client.currentWindow={...window};
    await assert.rejects(action,/berganti/);
    assert.equal(clicks,0);
  } finally {gui.dispose();}
});

test('a full queue does not consume cooldown or lose the inventory transition',async t=>{
  const {save,run,stop,sent,inventory,event}=fixture(t);
  save('busy',[wait]);
  for (let i=0;i<11;i++) run('busy');
  assert.throws(()=>run('busy'),/penuh/);
  save('chat',[chat('reply')],{auto:true,trigger:node('chat','Chat message',{contains:'hello',cooldown:60})});
  save('full',[chat('bag')],{auto:true,trigger:node('bag','Inventory full',{cooldown:60})});
  inventory.slots.fill({name:'dirt',count:64,stackSize:64});
  event('hello');
  await sleep(50);
  assert.deepEqual(sent,[]);
  stop('busy');
  event('hello');
  event('hello');
  await sleep(50);
  assert.deepEqual(sent,['reply','bag']);
});

test('a daily schedule blocked by the queue can still fire once in the same minute',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.UTC(2026,11,13,17,0,5)});
  const {save,run,stop,sent}=fixture(t);
  save('busy',[wait]);
  for (let i=0;i<11;i++) run('busy');
  save('daily',[chat('/daily')],{auto:true,trigger:node('when','Schedule',{time:'00:00',zone:'Asia/Jakarta'})});
  await sleep(45);
  assert.deepEqual(sent,[]);
  stop('busy');
  await sleep(60);
  assert.deepEqual(sent,['/daily']);
  t.mock.timers.tick(86400000);
  await sleep(45);
  assert.deepEqual(sent,['/daily','/daily']);
});

test('a change of ownership during a wait cancels both active and queued work',async t=>{
  const {save,run,runs,sent,bot}=fixture(t);
  save('busy',[wait]);
  save('next',[chat('stale')]);
  run('busy');
  run('next');
  bot.owner='another-member';
  await sleep(50);
  assert.deepEqual(runs(),[]);
  bot.owner='member';
  await sleep(35);
  assert.deepEqual(runs().map(r=>r.state),['Interrupted','Stopped']);
  assert.deepEqual(sent,[]);
});

test('stale dashboard actions and empty bot selections cannot target a new revision or all bots',async t=>{
  const {save,action,run,sent}=fixture(t);
  const first=save('revision',[chat('first')]);
  save('revision',[chat('second')],{version:first.version});
  for (const op of ['run','test','delete']) {
    assert.throws(()=>action(op,'revision',{version:first.version,bot:'Local'}),/Versi/);
  }
  for (const bot of ['',null,false,[]]) assert.throws(()=>action('run','revision',{bot}),/bot/);
  assert.deepEqual(sent,[]);
  run('revision');
  await turn();
  assert.deepEqual(sent,['second']);
});

test('Stop test targets the selected test and leaves Auto in the queue',async t=>{
  const {save,action,runs,event,stop}=fixture(t);
  save('scope',[wait],{trigger,auto:true});
  action('test','scope',{bot:'Local'});
  event('hello');
  action('stop','scope',{bot:'Local',mode:'Test'});
  await turn();
  assert.deepEqual(runs().map(r=>[r.mode,r.state]),[['Auto','Running'],['Test','Stopped']]);
  stop('scope');
});

test('fishing pauses before inventory control and resumes even when the macro fails',async t=>{
  const {save,run,session,runs}=fixture(t);
  const calls=[];
  session.fisher={
    wake(){calls.push(['wake',session.macroControl]);},
    async idle(){calls.push(['idle',session.macroControl]);},
  };
  save('equip',[node('item','Hold item',{hand:'Main hand',item:'iron_pickaxe'})]);
  run('equip');
  await turn();
  assert.deepEqual(calls,[['wake',true],['idle',true]]);
  assert.equal(runs()[0].state,'Failed');
  assert.equal(session.macroControl,false);
});

test('SQLite restart isolates invalid rows and never executes a disconnected legacy draft',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'macro-recovery-'));
  const file=join(directory,'test.sqlite');
  const first=fixture(t,file);
  const old=first.save('old',[chat('/stale'),wait],{auto:true});
  first.save('good',[chat('ready')],{auto:true});
  first.runner.close();
  old.steps[1].cut=true;
  const db=new DatabaseSync(file);
  db.prepare('UPDATE macros SET body=? WHERE id=?').run(JSON.stringify(old),'old');
  db.prepare('INSERT INTO macros VALUES(?,?,?,?)').run('member','invalid',1,'{');
  db.close();
  const next=fixture(t,file);
  try {
    await turn();
    assert.deepEqual(next.sent,['ready']);
    assert.throws(()=>next.run('old'),/terputus/);
    const data=next.runner.list('member');
    assert.equal(data.macros.find(m=>m.id==='old').auto,false);
    assert.equal(data.problems[0].id,'invalid');
    assert.deepEqual(next.runner.list('other').problems,[]);
  } finally {
    next.runner.close();
    unlinkSync(file);
    rmdirSync(directory);
  }
});
