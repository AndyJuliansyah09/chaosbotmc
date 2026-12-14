'use strict';
const assert = require('node:assert/strict');
const {setTimeout:sleep} = require('node:timers/promises');
const {mkdtempSync} = require('node:fs');
const path = require('node:path');

process.env.MACRO_LAB_PORT = '0';
process.env.MACRO_LAB_DB = path.join(mkdtempSync(path.join(require('node:os').tmpdir(),'macro-lab-test-')),'db.sqlite');
const {startLab} = require('./macro-lab.cjs');

const node = (id,type,config,branches)=>({id,type,config,...branches});
async function main() {
  const lab = await startLab();
  try {
    const landing = await fetch(lab.url,{redirect:'manual'});
    assert.equal(landing.status,303);
    const cookie = landing.headers.get('set-cookie').split(';')[0];
    const page = await fetch(new URL(landing.headers.get('location'),lab.url),{headers:{cookie}});
    assert.equal(page.status,200);
    assert.match(await page.text(),/\/fixture\/controls\.js/);
    const bots = await fetch(new URL('/api/member/status',lab.url),{headers:{cookie}}).then(res=>res.json());
    assert.equal(bots.bots[0].name,'BotMC-Lokal');
    assert.equal(bots.bots[0].state,'survival');
    for (const [headers,status] of [[{},403],[{cookie,'x-local-fixture':'1'},204]]) {
      const result = await fetch(new URL('/fixture/event/empty',lab.url),{method:'POST',headers});
      assert.equal(result.status,status);
    }
    async function check(body) {
      const result = await lab.api(body);
      assert.equal(result.status,200,JSON.stringify(result));
      return result;
    }
    async function until(fn,label) {
      for(let i=0;i<120;i++) {
        const result=await fn();
        if(result) return result;
        await sleep(50);
      }
      throw Error('Timeout '+label+' · '+JSON.stringify((await check()).runs.slice(0,2)));
    }
    async function setup(id,type,c,opts={}) {
      return check({action:'save',id,macro:{id,name:id,auto:opts.auto ?? true, assignment:{mode:'allAccessible',bots:[]},
        trigger:node('event',type,{cooldown:30,...c}),stops:opts.stops || [],
        steps:opts.steps || [node('chat','Chat',{text:'/phase-'+id})]}});
    }
    async function emitted(command) {
      await until(()=>lab.commands.includes(command),command);
    }
    async function remove(id) { await check({id,action:'delete'}); }
    async function trigger(id,type,c,fire) {
      await setup(id,type,c);
      await sleep(850);
      await fire?.();
      await emitted('/phase-'+id);
      await remove(id);
      console.log('PASS trigger '+type);
    }
    await trigger('join','Join',{},lab.events.rejoin);
    await trigger('timer','Timer',{seconds:1,jitter:0});
    // Avoid setting up a current-minute trigger just as that minute ends.
    if (Date.now()%60000 > 58000) await sleep(60050-Date.now()%60000);
    const utc = new Date();
    await trigger('schedule','Schedule',{zone:'UTC',time:utc.toISOString().slice(11,16)});
    await trigger('damaged','Damaged',{damage:2},lab.events.damage);
    await trigger('death','Death',{},lab.events.death);
    await trigger('player','Player joins',{player:'Visitor'},lab.events.player);
    const sender = await lab.events.player();
    await setup('chat','Chat message',{contains:'phase hello',sender:sender.toUpperCase()},{steps:[
      node('set','Set variable',{name:'said',source:'Trigger chat',valueType:'Text'}),
      node('send','Chat',{text:'Seen {{said}}'}),
    ]});
    await sleep(850);
    await lab.events.chat('phase hello');
    await until(()=>lab.commands.some(text=>text.includes('Seen') && text.includes('phase hello')),'Chat message variable');
    await remove('chat');
    console.log('PASS Chat message + Trigger chat variable');
    await trigger('full','Inventory full',{capacity:'No empty slot',fireAlreadyFull:false},lab.events.fill);

    for (const [i,type,config,fire] of [
      [1,'Damaged',{damage:1},lab.events.damage],
      [2,'Chat message',{contains:'cancel me'},()=>lab.events.chat('cancel me')],
      [3,'Player joins',{player:'Visitor'},lab.events.player],
      [4,'Inventory full',{capacity:'No empty slot'},lab.events.fill],
      [5,'Death',{},lab.events.death],
    ]) {
      await lab.events.empty();
      await sleep(300);
      const id = 'stop-'+i;
      await setup(id,'Join',{}, {auto:false,stops:[node('stop',type,config)],steps:[
        node('wait','Wait',{seconds:2}),node('bad','Chat',{text:'/forbidden-'+i}),
      ]});
      await check({id,action:'test',bot:'BotMC-Lokal'});
      await until(async()=>(await check()).runs.find(r=>r.macro===id && r.state==='Running'),'running '+id);
      await fire();
      await until(async()=>(await check()).runs.find(r=>r.macro===id && r.state==='Stopped'),'stop '+type);
      assert.ok(!lab.commands.includes('/forbidden-'+i));
      console.log('PASS stop '+type);
      await remove(id);
      await sleep(400);
    }
    await setup('logic','Join',{}, {auto:false,steps:[
      node('value','Set variable',{name:'threshold',source:'Manual',valueType:'Number',value:'12'}),
      node('variable','If',{check:'A variable',variable:'threshold',operator:'>',operand:'9'}, {
        yes:[node('health','If',{check:'Health is low',hp:2},{
          yes:[node('badHealth','Chat',{text:'/bad-health'})],
          no:[node('ok','Chat',{text:'/phase-logic'})],
        })],
        no:[node('badVar','Chat',{text:'/bad-var'})],
      }),
    ]});
    await check({id:'logic',action:'run'});
    await emitted('/phase-logic');
    assert.ok(!lab.commands.includes('/bad-health') && !lab.commands.includes('/bad-var'));
    console.log('PASS Run now, Manual variable, If variable, If health, loopback browser entry');

    for (const [id,capacity,extra] of [
      ['slots','No empty slot',{}], ['item','No room for item',{item:'minecraft:dirt'}],
    ]) {
      await setup(id,'Join',{}, {auto:false,steps:[node('capacity','If',{check:'Inventory full',capacity,...extra},{
        yes:[node('yes','Chat',{text:'/bag-full-'+id})],
        no:[node('no','Chat',{text:'/bag-space-'+id})],
      })]});
      for (const [full,command] of [[false,'/bag-space-'],[true,'/bag-full-']]) {
        await lab.events[full ? 'fill' : 'empty']();
        const client = lab.instance.session.bot;
        await until(()=>Boolean(client.inventory.slots[10]) === full,'inventory packet');
        await check({id,action:'test',bot:'BotMC-Lokal'});
        await emitted(command+id);
      }
    }
    console.log('PASS If Inventory full: Yes and No for both capacity modes');

    const id = 'stop-nearby';
    await setup(id,'Join',{}, {auto:false,stops:[node('near','Player appears',{player:'Visitor',radius:4})],steps:[
      node('wait','Wait',{seconds:5}),node('bad','Chat',{text:'/forbidden-nearby'}),
    ]});
    const start = () => check({id,action:'test',bot:'BotMC-Lokal'});
    const run = async runId => (await check()).runs.find(row=>row.id === runId);
    const [first] = (await start()).runs;
    await until(async()=>(await run(first))?.state==='Running','waiting for nearby player');
    const listed = await lab.events.player();
    const distance = await lab.events.nearby(15);
    const client = lab.instance.session.bot;
    await until(()=>client.players[listed] && Object.values(client.entities).some(entity=>entity.username===distance),'distant entity packet');
    await sleep(350);
    assert.equal((await run(first)).state,'Running');
    await lab.events.nearby();
    const stopped = await until(async()=>{ const row=await run(first); return row?.state==='Stopped' && row; },'nearby stop');
    assert.ok(stopped.log.includes('Kondisi stop · Player appears'));
    const [second] = (await start()).runs;
    await until(async()=>(await run(second))?.state==='Stopped','already nearby before run');
    assert.ok(!lab.commands.includes('/forbidden-nearby'));
    console.log('PASS Player appears: player list and distant spawn ignored, nearby spawn and initial presence stop the run');
  } finally { lab.close(); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
