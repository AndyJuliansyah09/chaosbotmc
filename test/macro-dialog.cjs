'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {once} = require('node:events');
const {setTimeout:sleep} = require('node:timers/promises');
const {mkdtempSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const protocol = require('minecraft-protocol');
const mineflayer = require('mineflayer');
const nbt = require('prismarine-nbt');
const {installMacroDialog} = require('../src/macro-dialog');
const {createMacros} = require('../src/macros');

const version='1.21.6';
const game=require('minecraft-data')(version);
const notice=title=>nbt.comp({type:nbt.string('minecraft:notice'),title:nbt.comp({text:nbt.string(title)})});
const selection={dialogKind:'Notice',dialogId:'demo:notice',title:'Fixture dialog'};
const node=(id,type,config={})=>({id,type,config});
const check=(id,config)=>({...node(id,'If',{...config,check:'Dialog is open'}),yes:[],no:[]});

test('dialog packets drive member trigger, stop and conditions on Minecraft 1.21.6',async ()=>{
  const registryCodec={...game.loginPacket.dimensionCodec,'minecraft:dialog':{
    id:'minecraft:dialog',entries:[{key:'demo:notice',value:notice('Fixture dialog')}],
  }};
  const server=protocol.createServer({version,host:'127.0.0.1',port:0,'online-mode':false,registryCodec});
  let wire,client,runner;
  const sent=[];
  try {
    server.on('playerJoin',connection=>{
      wire=connection;
      const {dimensionCodec,...login}=game.loginPacket;
      connection.write('login',{...login,entityId:connection.id});
      connection.write('position',{teleportId:1,x:.5,y:64,z:.5,dx:0,dy:0,dz:0,yaw:0,pitch:0,flags:{}});
      connection.write('update_health',{health:20,food:20,foodSaturation:5});
      connection.on('chat_command',packet=>sent.push(packet.command));
    });
    if (!server.socketServer.listening) await once(server,'listening');
    client=mineflayer.createBot({host:'127.0.0.1',port:server.socketServer.address().port,version,auth:'offline',
      username:'DialogTest',physicsEnabled:false,plugins:{macroDialog:installMacroDialog}});
    await once(client,'spawn',{signal:AbortSignal.timeout(7000)});
    const bot={name:'DialogTest',session:{booted:true,bot:client},chatCooldownRemaining:()=>0,
      sendChat:text=>{client.chat(text);return {ok:true};}};
    const file=join(mkdtempSync(join(tmpdir(),'botmc-dialog-')),'test.sqlite');
    runner=createMacros({manager:{list:[bot]},members:{owns:actor=>actor.id==='member'},file,interval:40});
    const api=(body)=>runner.mutate('member',body);
    const save=(id,steps,opts={})=>api({id,action:'save',macro:{
      id,name:id,assignment:{mode:'allAccessible',bots:[]},auto:false,trigger:node('join','Join'),stops:[],steps,...opts,
    }});
    const start=id=>api({id,action:'test',bot:bot.name}).runs[0];
    function show(dialog) {
      if (!dialog.data) return wire.write('show_dialog',{dialog});
      // minecraft-protocol 1.68 skips the marker byte for inline registry entries.
      // Set the zero marker explicitly just after the packet ID VarInt.
      const packet=wire.serializer.createPacketBuffer({name:'show_dialog',params:{dialog}});
      let index=0;
      while (packet[index++] & 0x80) {}
      packet[index]=0;
      wire.writeRaw(packet);
    }
    const clear=()=>wire.write('clear_dialog',{});
    const rows=()=>runner.list('member').runs;
    async function until(get,label) {
      for(let i=0;i<160;i++) {
        const result=get();
        if (result) return result;
        await sleep(25);
      }
      assert.fail(label+' · '+JSON.stringify(rows().slice(0,6)));
    }
    const state=(id,value)=>until(()=>rows().find(r=>r.macro===id && r.state===value),id+' '+value);
    const end=id=>until(()=>rows().find(r=>r.id===id && r.finish),'run '+id);
    const forbidden=node('send','Chat',{text:'/forbidden'});

    assert.throws(()=>save('invalid',[],{trigger:node('dialog','Dialog opens',{dialogId:'bad id'})}),/Dialog/);
    assert.throws(()=>save('invalid',[check('bad',{title:7})]),/Dialog/);
    await save('registered',[check('matching',selection),check('wrong',{dialogId:'demo:wrong'})],{
      auto:true,trigger:node('dialog','Dialog opens',selection),
    });
    show({data:notice('Fixture dialog')});
    await until(()=>client.macroDialog.read()?.title==='Fixture dialog','inline dialog');
    assert.equal(client.macroDialog.read().id,'');
    assert.equal(rows().filter(r=>r.macro==='registered').length,0,'an inline title is not a registry ID');
    show({dialog:0});
    const registered=await state('registered','Completed');
    assert.equal(registered.mode,'Auto');
    assert.deepEqual(registered.log.filter(x=>x==='Yes'||x==='No'),['Yes','No']);
    assert.equal(client.macroDialog.read().id,'demo:notice');
    api({id:'registered',action:'delete'});

    save('inline',[check('match',{dialogKind:'minecraft:notice',title:'other screen'})]);
    show({data:notice('Other Screen')});
    await until(()=>client.macroDialog.read()?.title==='Other Screen','inline replacement');
    assert.ok((await end(start('inline'))).log.includes('Yes'));
    clear();
    await until(()=>!client.macroDialog.read(),'clear_dialog');
    assert.ok((await end(start('inline'))).log.includes('No'));

    save('stop',[node('wait','Wait',{seconds:6}),forbidden],{stops:[node('stop','Dialog opens',selection)]});
    const stopping=start('stop');
    show({data:notice('Fixture dialog')});
    await until(()=>client.macroDialog.read()?.title==='Fixture dialog','nonmatching stop packet');
    assert.equal(rows().find(r=>r.id===stopping).state,'Running');
    show({dialog:0});
    assert.equal((await end(stopping)).log.at(-1),'Kondisi stop · Dialog opens');
    await save('blocker',[node('wait','Wait',{seconds:5})]);
    start('blocker');
    save('queued',[forbidden],{auto:true,trigger:node('dialog','Dialog opens',selection)});
    show({dialog:0});
    await state('queued','Queued');
    clear();
    await until(()=>!client.macroDialog.read(),'dialog closed while queued');
    api({id:'blocker',action:'stop'});
    assert.match((await state('queued','Interrupted')).log.at(-1),/Dialog pemicu/);
    api({id:'queued',action:'delete'});

    save('delayed',[node('wait','Wait',{seconds:1}),forbidden],{auto:true,trigger:node('dialog','Dialog opens',selection)});
    show({dialog:0});
    await state('delayed','Running');
    show({dialog:0});
    assert.match((await state('delayed','Stopped')).log.at(-1),/Dialog pemicu/);
    assert.deepEqual(sent,[]);

    save('repeat',[{...node('repeat','Repeat',{repeatMode:'While',limit:3,check:'Dialog is open',...selection}),
      body:[node('wait','Wait',{seconds:1})]}]);
    const loop=start('repeat');
    await until(()=>rows().find(r=>r.id===loop)?.log.includes('Wait'),'Repeat While entered');
    clear();
    assert.equal((await end(loop)).state,'Completed');
    assert.equal((await end(loop)).log.filter(line=>line.startsWith('Repeat ·')).length,1);
    show({dialog:99});
    await until(()=>client.macroDialog.read() && !client.macroDialog.read().id,'unresolved registry reference');
    assert.equal(client.macroDialog.read().title,'');
  } finally {
    runner?.close();
    client?.quit();
    server.close();
  }
});
