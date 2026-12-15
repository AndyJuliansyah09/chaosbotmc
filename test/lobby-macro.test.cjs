'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Session } = require('../src/session');
const { createMembers } = require('../src/members');
const { normalizeBot } = require('../src/config');
const { destinationSlot } = require('../src/lobby');

const login = {type:'Login'};
const acid = {type:'Destination',server:'Acid'};

test('member lobby settings survive reload, hide passwords and roll back failed writes', t => {
  const previous = process.env.BOTMC_MEMBER_KEY;
  process.env.BOTMC_MEMBER_KEY = 'aa'.repeat(32);
  t.after(() => {
    if (previous === undefined) delete process.env.BOTMC_MEMBER_KEY;
    else process.env.BOTMC_MEMBER_KEY = previous;
  });
  const actor = {id:'member'};
  const bot = {name:'Test', cfg:normalizeBot({owner:actor.id},'Test')};
  let fail = false;
  const service = createMembers({
    cfg:{members:{enabled:false, accounts:[actor,{id:'other'}]}},
    manager:{get:name=>name===bot.name ? bot : null},
    saveConfig() { if (fail) throw Error('disk'); },
  });
  const read = () => service.lobbyMacro(actor,{bot:bot.name,action:'lobby'});
  const save = (steps,revision,password) => service.lobbyMacro(actor,{bot:bot.name,action:'saveLobby',steps,revision,password});
  assert.deepEqual(read().steps,[login,{type:'Wait',seconds:3},{type:'Destination',server:'Survival'}]);
  assert.throws(()=>service.lobbyMacro({id:'other'},{action:'lobby',bot:bot.name}));
  assert.throws(()=>save([login,login],0));
  assert.throws(()=>save([{type:'Wait',seconds:0}],0));
  assert.throws(()=>save([acid,login],0));
  assert.throws(()=>save([login],0,'bad password'));
  const secret = 'test-only-example';
  const result = save([login,acid],0,secret);
  assert.equal(result.hasPassword,true);
  assert.ok(!JSON.stringify([result,bot.cfg]).includes(secret));
  assert.equal(service.passwordFor(bot.cfg),secret);
  assert.throws(()=>save([],0));
  save([],1);
  bot.cfg = normalizeBot(JSON.parse(JSON.stringify(bot.cfg)),bot.name);
  assert.deepEqual(read().steps,[]);
  assert.equal(service.passwordFor(bot.cfg),secret);
  fail = true;
  assert.throws(()=>save([login],2,'other'));
  assert.deepEqual(read().steps,[]);
  assert.equal(service.passwordFor(bot.cfg),secret);
});

test('Microsoft account can be added without a label or offline username', () => {
  const actor = {id:'member'};
  const bots = [];
  const service = createMembers({
    cfg:{members:{enabled:false,accounts:[actor],maxBots:4,maxPerMember:4}},
    manager:{list:bots,addBot(data) {
      const bot = {name:data.name,cfg:normalizeBot(data,data.name)};
      bots.push(bot);
      return bot;
    }},
  });
  const first = service.add(actor,{auth:'microsoft'});
  const second = service.add(actor,{auth:'microsoft',password:'old-form-value'});
  assert.equal(second.cfg.passwordEnc,'');
  const session = new Session({cfg:{...first.cfg,lobby:{...first.cfg.lobby,steps:[login,acid]}}});
  assert.equal(session.autoLogin,false);
  assert.equal(session.destination,'Acid');
  assert.notEqual(first.name, second.name);
  assert.notEqual(first.cfg.authId, second.cfg.authId);
  assert.equal(service.add(actor,{auth:'offline',username:'PlayerLocal'}).name,'PlayerLocal');
  assert.equal(normalizeBot({...first.cfg,profileName:'MinecraftUser'},first.name).profileName,'MinecraftUser');
});

function menu() {
  const win = {inventoryStart:27,slots:[],title:'Lobby'};
  win.slots[11] = {name:'grass_block',displayName:'Survival'};
  win.slots[14] = {name:'bucket',customName:'§aAcid Island'};
  return win;
}

test('Acid must match exactly one menu item and never falls back to Survival',()=>{
  const win = menu();
  assert.equal(destinationSlot(win,'Acid',11),14);
  assert.equal(destinationSlot(win,'Survival',11),11);
  win.slots[16] = win.slots[14];
  assert.equal(destinationSlot(win,'Acid',11),null);
  win.slots[30] = win.slots[14];
  delete win.slots[14];
  delete win.slots[16];
  assert.equal(destinationSlot(win,'Acid',11),null);
});

for (const [title,steps,expected,prompt=true] of [
  ['login only',[login],['/login sample']],
  ['all nodes deleted',[],[]],
  ['acid only',[acid],[14]],
  ['login and acid',[login,acid],['/login sample',14]],
  ['login and acid without server prompt',[login,acid],['/login sample',14],false],
]) {
  test(title,async ({mock})=>{
    mock.timers.enable({apis:['setTimeout','Date']});
    const actions = [];
    const states = [];
    const session = new Session({
      cfg:{fishing:false,lobby:{enabled:true,hotbar:4,slot:11,steps}},
      server:{host:'localhost',port:25565},ctx:{},log(){},
      setState:state=>states.push(state),onSessionEnd:()=>assert.fail('unexpected disconnect'),
    });
    const bot = session.bot = new EventEmitter();
    session.serverPassword = 'sample';
    bot.chat = text=>actions.push(text);
    bot.inventory = {items:()=>[]};
    bot.setQuickBarSlot = ()=>{};
    bot.activateItem = ()=>{ bot.currentWindow=menu(); bot.emit('windowOpen',bot.currentWindow); };
    bot.clickWindow = async slot=>{ actions.push(slot); bot.emit('respawn'); };
    if (prompt) {
      session.handleAuth('/login <password>');
      session.handleAuth('/login <password>');
    }
    let done = false;
    const execution = session.boot().finally(()=>{done=true;});
    for(let i=0;i<160 && !done;i++){
      mock.timers.tick(1000);
      await Promise.resolve();
    }
    await execution;
    assert.deepEqual(actions,expected);
    assert.equal(session.booted,true);
    const state = steps.includes(acid) ? 'acid' : 'lobby';
    assert.equal(states.at(-1),state);
    await session.setManual(true);
    await session.setManual(false);
    assert.equal(states.at(-1),state);
    session.tab.stop();
  });
}
