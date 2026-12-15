'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {join}=require('node:path');
const fs=require('node:fs');
const {setTimeout:sleep}=require('node:timers/promises');
const root=fs.mkdtempSync(join(require('node:os').tmpdir(),'botmc-modules-'));
process.env.BOT_CONFIG=join(root,'config.json');
process.env.BOTMC_MEMBER_KEY='a1'.repeat(32);
process.env.MACRO_LAB_PORT='0';
process.env.MACRO_LAB_DB=join(root,'test.sqlite');
const {startLab}=require('./macro-lab.cjs');
const {settings,pauseReason,validateHit,hitTick}=require('../src/automation');
const {accountCache,clearAccount}=require('../src/account-cache');

test('encrypted cache is isolated and rejects writes after unlink',async()=>{
  const cfg={auth:'microsoft',owner:'fixture',authId:'local-test'};
  let active=true;
  const store=(owner='fixture')=>accountCache({...cfg,owner},()=>active)({cacheName:'live'});
  const cache=store();
  await cache.setCached({token:'fixture-token'});
  await cache.setCachedPartial({key:123});
  const dir=join(root,'data','microsoft');
  assert.ok(!fs.readFileSync(join(dir,fs.readdirSync(dir)[0])).includes('fixture-token'));
  assert.deepEqual(await store().getCached(),{token:'fixture-token',key:123});
  assert.deepEqual(await store('other').getCached(),{});
  await accountCache(cfg,()=>active)({cacheName:'mca'}).setCached({token:'java-fixture'});
  const refresh=accountCache(cfg,()=>active,true);
  assert.deepEqual(await refresh({cacheName:'mca'}).getCached(),{});
  assert.equal((await refresh({cacheName:'live'}).getCached()).token,'fixture-token');
  active=false;
  clearAccount(cfg);
  await assert.rejects(cache.setCached({late:true}));
  assert.deepEqual(fs.readdirSync(dir),[]);
});

test('failure alerts are opt-in, owner-only and rate limited',async()=>{
  const owner='123456789@c.us';
  const sent=[];
  const members=require('../src/members').createMembers({
    cfg:{members:{enabled:false,accounts:[{id:owner}]}},
    notify:{sendWhatsApp:async (...args)=>sent.push(args)}
  });
  const bot={name:'Fixture',cfg:{owner,automation:{notify:false}}};
  await members.notifyFailure(owner,bot);
  bot.cfg.automation.notify=true;
  await members.notifyFailure('111111111@c.us',bot);
  assert.equal(sent.length,0);
  await members.notifyFailure(owner,bot);
  await members.notifyFailure(owner,bot);
  assert.equal(sent.length,1);
  assert.equal(sent[0][0],owner);
});

test('reconnect obeys emergency stop and a zero retry limit after a stable connection',()=>{
  const {BotInstance}=require('../src/manager');
  for(const [retries,emergencyStop] of [[0,false],[5,true]]) {
    const session={booted:true,startedAt:Date.now()-120000,emergencyStop,destroy(){}};
    const instance={session,attempts:0,env:{},cfg:{automation:{retries}},wantRun:true,
      log(){},emitEvent(){},setState(state){this.state=state;}};
    BotInstance.prototype.onSessionEnd.call(instance,session,'test',{});
    assert.equal(instance.state,'stopped');
    assert.equal(instance.wantRun,false);
  }
});

test('session rejected by Minecraft refreshes once, then stops', ({mock})=>{
  mock.timers.enable({apis:['setTimeout']});
  const {BotInstance}=require('../src/manager');
  const instance={attempts:0,env:{},cfg:{auth:'microsoft'},wantRun:true,
    log(){},emitEvent(){},setState(state){this.state=state;}};
  for (const expected of ['reconnecting','stopped']) {
    const session={booted:false,deviceOwner:'requesting-session',destroy(){}};
    instance.session=session;
    BotInstance.prototype.onSessionEnd.call(instance,session,'fixture',{javaRejected:true});
    assert.equal(instance.state,expected);
  }
  assert.equal(instance.wantRun,false);
  assert.equal(instance.refreshMinecraftToken,true);
  clearTimeout(instance.reconnectTimer);
});

test('device code uses the authenticated Java profile during the online-mode handshake', async t=>{
  const {once} = require('node:events');
  const {Session} = require('../src/session');
  const {Authflow} = require('prismarine-auth');
  const profile = {name:'LocalPremium',id:'d47e7cae7a254c4aa8e3d4257cc194f0',properties:[]};
  const token = 'fixture-java-token';
  let joined, codeShown;
  t.mock.method(require('yggdrasil'),'server', () => ({
    join(accessToken, uuid, serverId, secret, publicKey, done) {
      joined = {accessToken,uuid,serverId,secret,publicKey};
      done(null);
    },
    hasJoined(name, serverId, secret, publicKey, done) {
      if (joined?.accessToken !== token || joined.uuid !== profile.id || name !== profile.name ||
          serverId !== joined.serverId || !secret.equals(joined.secret) || !publicKey.equals(joined.publicKey)) {
        return done(Error('Join token or profile did not match'));
      }
      done(null, profile);
    }
  }));
  t.mock.method(Authflow.prototype,'getMinecraftJavaToken',async function(){
    this.codeCallback({user_code:'TEST-1234',verification_uri:'https://www.microsoft.com/link',expires_in:900});
    return {token,profile};
  });
  const server = require('minecraft-protocol').createServer({
    host:'127.0.0.1',port:0,version:'1.20.1','online-mode':true,enforceSecureProfile:false,
  });
  t.after(()=>server.close());
  await once(server,'listening',{signal:AbortSignal.timeout(5000)});
  let saved;
  const session = new Session({
    cfg:{auth:'microsoft',authId:'mock-online-id',owner:'member',lobby:{steps:[]}},
    server:{host:'127.0.0.1',port:server.socketServer.address().port,version:'1.20.1'},
    env:{},baseLog:[],saveMicrosoftProfile(value){saved=value;},
    viewDistance:()=>3,log(){},setState(state){
      if (state === 'microsoft') codeShown = session.deviceCode.code;
    },onSessionEnd(){}
  });
  t.after(()=>session.destroy());
  const login = once(server,'login',{signal:AbortSignal.timeout(8000)});
  session.deviceOwner = 'requesting-session';
  session.start();
  const [client]=await login;
  assert.equal(client.username,profile.name);
  assert.equal(saved,profile.name);
  assert.equal(codeShown,'TEST-1234');
  assert.equal(session.deviceCode,null);
  assert.equal(joined.accessToken,token);
});

test('WIB schedule, player exclusion and control priorities',()=>{
  const automation={...settings({}),from:'22:00',until:'05:00'};
  assert.equal(pauseReason({automation},Date.parse('2026-10-01T23:12:00+07:00')),'');
  assert.ok(pauseReason({automation},Date.parse('2026-10-01T05:00:00+07:00')));
  assert.throws(()=>validateHit({...automation,target:'player'}));
  const target={id:1,type:'player',name:'zombie',position:{distanceTo:()=>2}};
  let hits=0;
  const bot={entity:{},health:20,entityAtCursor:()=>target,entities:{1:target},attack:()=>hits++};
  const s={booted:true,hit:automation,bot};
  hitTick(s,1);
  target.type='mob';
  for(const key of ['manual','macroControl','macroEating','casting','fishingEnabled','dead']) hitTick({...s,[key]:true},2);
  assert.equal(hits,0);
  hitTick(s,3);
  hitTick(s,4);
  assert.equal(hits,1);
});

test('Auto Fishing observes its own bobber, pauses, resumes and reels on the bite packet',async t=>{
  const lab=await startLab();
  t.after(()=>lab.close());
  const {instance,events,signs,api}=lab;
  const bot=instance.name;
  instance.cfg.fishingOpts={biteTimeoutMs:15000,reelDelay:80,recastDelay:2000};
  events.stock({36:['fishing_rod',1]});
  const toggle=async(command,revision)=>{
    const result=await api({action:'automation',bot,command,on:true,revision});
    assert.equal(result.status,200,result.error);
  };
  await toggle('fish',0);
  for(let n=0;n<50 && !signs.uses.length;n++) await sleep(100);
  assert.equal(signs.uses.length,1);
  const own=events.bobber(true);
  const nearby=events.bobber(false);
  await sleep(2200);
  events.bite(nearby);
  await sleep(300);
  assert.equal(signs.uses.length,1);
  await toggle('pause',1);
  await sleep(120);
  events.bite(own);
  await sleep(250);
  assert.equal(signs.uses.length,1);
  await toggle('resume',2);
  for(let n=0;n<40 && !instance.session.casting;n++) await sleep(100);
  events.bite(own);
  await sleep(420);
  assert.equal(signs.uses.length,2);
  assert.equal(instance.caught,1);
  await toggle('pause',3);
});

test('My Bot and macro share control, pause, templates and statistics',async t=>{
  const lab=await startLab({physicsEnabled:true});
  t.after(()=>lab.close());
  const {instance,api}=lab;
  const bot=instance.name;
  const session=instance.session;
  const change=(command,on,revision)=>api({action:'automation',bot,command,on,revision});
  const ok=async promise=>{
    const result=await promise;
    assert.equal(result.status,200,result.error);
    return result;
  };
  await ok(change('fish',true,0));
  assert.ok(session.fishingEnabled);
  assert.equal((await change('hit',true,0)).status,400);
  await ok(change('hit',true,1));
  assert.ok(!session.fishingEnabled && session.hit);
  const client=session.bot;
  const mob=lab.events.spawnEntity('zombie',2,.5);
  await sleep(200);
  await client.lookAt(client.entities[mob].position.offset(0,1,0),true);
  for(let n=0;n<35 && lab.inventoryPackets.hits.length<2;n++) await sleep(100);
  assert.deepEqual(lab.inventoryPackets.hits,[mob,mob]);
  const id='module-test';
  const step=(type,config={})=>({id:type.replaceAll(' ','_'),type,config});
  const macro={id,name:'Module',auto:false,assignment:{mode:'explicit',bots:[bot]},trigger:step('Join'),stops:[],
    steps:[step('Start fishing'),step('Wait',{seconds:3}),step('Stop fishing')]};
  await ok(api({action:'save',id,macro}));
  await ok(api({action:'test',id,bot,version:1}));
  await sleep(180);
  assert.ok(!session.hit && session.fishingEnabled);
  assert.equal((await api()).live[0].node,'Wait');
  await sleep(1150);
  assert.equal(lab.inventoryPackets.hits.length,2);
  const second={...macro,auto:true,id:'check-join',steps:[step('Stop fishing')]};
  await ok(api({action:'save',macro:second,id:second.id}));
  await ok(change('pause'));
  await sleep(450);
  assert.ok(session.automation.paused);
  assert.equal((await api({action:'test',bot,id})).status,400);
  await ok(change('resume',false,3));
  await sleep(500);
  const history=await ok(api({action:'history',macro:id}));
  assert.equal(history.runs.length,1);
  assert.equal(history.runs[0].state,'Stopped');
  assert.equal((await ok(api({action:'history',macro:second.id}))).runs.length,0);
  assert.equal((await ok(api({action:'history',before:history.runs[0].id}))).runs.length,0);
  await ok(api({action:'test',id,bot,version:1,startAt:'Stop_fishing'}));
  await sleep(100);
  assert.equal(session.fishingEnabled,false);
  const count=stats=>stats.rows.filter(row=>row.metric==='fish').reduce((sum,row)=>sum+row.value,0);
  const prior=count(await ok(api({action:'stats',bot})));
  session.recordMetric('fish',2);
  const stats=await ok(api({action:'stats',bot}));
  assert.equal(count(stats),prior+2);
  await ok(api({action:'publish',id,version:1}));
  const gallery=await ok(api({action:'gallery'}));
  assert.equal(gallery.templates.length,1);
  const imported=await ok(api({action:'import',macro:gallery.templates[0].macro}));
  assert.equal(imported.macro.auto,false);
  assert.deepEqual(imported.macro.assignment.bots,[]);
  assert.equal((await api({action:'import',macro:{...macro,steps:[step('Chat',{text:'/login secret'})]}})).status,400);
  await ok(api({action:'unpublish',id:gallery.templates[0].id}));
  assert.equal((await api({action:'gallery'})).templates.length,0);
  const strikes={...macro,id:'mob-loop',steps:[
    step('Start auto hit',{target:'zombie',reach:3,interval:500}),
    step('Wait',{seconds:2}),
    step('Stop auto hit')
  ]};
  await ok(api({action:'save',id:strikes.id,macro:strikes}));
  await ok(api({action:'test',bot,id:strikes.id,version:1}));
  await sleep(2350);
  assert.ok(lab.inventoryPackets.hits.length>2);
  assert.equal(session.hit,null);
  const done=lab.inventoryPackets.hits.length;
  await sleep(700);
  assert.equal(lab.inventoryPackets.hits.length,done);
  assert.equal((await ok(api({action:'history',macro:strikes.id}))).runs[0].state,'Completed');
});
