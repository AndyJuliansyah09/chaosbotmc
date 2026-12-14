'use strict';

const assert = require('node:assert/strict');
const {setTimeout: sleep} = require('node:timers/promises');
const {mkdtempSync} = require('node:fs');
const {join} = require('node:path');
process.env.MACRO_LAB_PORT = '0';
process.env.MACRO_LAB_DB = join(mkdtempSync(join(require('node:os').tmpdir(),'botmc-flow-')),'test.sqlite');
const {startLab} = require('./macro-lab.cjs');
const {collect,createTaskLocks} = require('../src/macro-flow');

async function main() {
  const lab = await startLab({twoBots:true});
  try {
    const id = 'mining-turns';
    async function api(body) {
      const result = await lab.api(body);
      assert.equal(result.status,200,JSON.stringify(result));
      return result;
    }
    async function until(get) {
      for (let i=0;i<430;i++) {
        const value = await get();
        if (value) return value;
        await sleep(40);
      }
      assert.fail('Timeout · '+JSON.stringify((await api()).runs.slice(0,4)));
    }
    const test = (bot='BotMC-Lokal', macro=id) => api({action:'test',id:macro,bot}).then(value=>value.runs[0]);
    const terminal = runId => until(async()=>(await api()).runs.find(run=>run.id===runId && run.finish));
    function starts(offset) { return lab.mining.packets.slice(offset).filter(packet=>packet.status===0).map(packet=>packet.bot); }
    function countRounds(run) { return run.log.filter(entry=>entry.startsWith('Repeat ·')).length; }
    let macro = (await api()).macros.find(m=>m.id===id);
    const single = await terminal(await test());
    assert.equal(single.state,'Completed',single.log.join(' → '));
    assert.equal(countRounds(single),2);
    assert.match(single.log.join(' '),/For each · 1 \/ 1 · target/);
    assert.ok(starts(0).length>=2);
    assert.ok(starts(0).every(bot=>bot==='BotMC-Lokal'));
    console.log('PASS Test: For each coordinates, Repeat twice, real mining packets');

    const offset = lab.mining.packets.length;
    macro = (await api({action:'save',id,macro:{...macro,auto:true}})).macro;
    await lab.events.player();
    const completed = await until(async()=>{
      const results = (await api()).runs.filter(run=>run.macro===id && run.mode==='Auto' && run.finish);
      return results.length===2 && results;
    });
    assert.equal(completed.every(run=>run.state==='Completed' && countRounds(run)===2),true,JSON.stringify(completed));
    const chronology = starts(offset);
    const groups = chronology.filter((bot,index)=>!index || chronology[index-1]!==bot);
    assert.equal(new Set(groups).size,2);
    assert.equal(groups.length,2,'Mining packets must contain one contiguous turn per bot');
    console.log('PASS Auto: two bots queued by one local join, followed by exclusive non-overlapping mining turns');

    macro = (await api({action:'save',id,macro:{...macro,auto:false}})).macro;
    await lab.events.hard();
    const activeOffset = lab.mining.packets.length;
    const holder = await test();
    await until(()=>starts(activeOffset).includes('BotMC-Lokal'));
    const waiting = await test('BotMC-Rekan');
    await until(async()=>(await api()).runs.find(run=>run.id===waiting && run.log.includes('Menunggu giliran · local-quarry')));
    assert.equal(starts(activeOffset).includes('BotMC-Rekan'),false);
    await api({action:'stop',id,bot:'BotMC-Lokal'});
    const first = await terminal(holder);
    assert.equal(first.state,'Stopped',first.log.join(' → '));
    const second = await terminal(waiting);
    assert.equal(second.state,'Completed',second.log.join(' → '));
    const packets = lab.mining.packets.slice(activeOffset);
    assert.deepEqual(packets.slice(0,3).map(({bot,status})=>[bot,status]),[
      ['BotMC-Lokal',0],['BotMC-Lokal',1],['BotMC-Rekan',0],
    ]);
    console.log('PASS Stop cancels the current dig before handing the lock to the waiter');

    const disconnectOffset = lab.mining.packets.length;
    const disconnected = await test();
    await until(()=>starts(disconnectOffset).includes('BotMC-Lokal'));
    const stale = await test();
    const successor = await test('BotMC-Rekan');
    await until(async()=>(await api()).runs.find(run=>run.id===successor && run.log.includes('Menunggu giliran · local-quarry')));
    await lab.events.rejoin();
    assert.equal((await terminal(disconnected)).state,'Stopped');
    assert.equal((await terminal(stale)).state,'Interrupted');
    await until(()=>starts(disconnectOffset).includes('BotMC-Rekan'));
    await api({action:'stop',id,bot:'BotMC-Rekan'});
    assert.equal((await terminal(successor)).state,'Stopped');
    assert.deepEqual(starts(disconnectOffset),['BotMC-Lokal','BotMC-Rekan']);
    console.log('PASS Disconnect releases the mining lease and reconnect never replays the old queue');

    const logicId = 'checks';
    const node = (id,type,config,body) => ({id,type,config,...(body ? {body} : {})});
    const put = (id,name,value) => node(id,'Set variable',{name,value,source:'Manual',valueType:'Number'});
    const base = {
      id:logicId,name:'Repeat checks',auto:false,assignment:{mode:'explicit',bots:['BotMC-Lokal']},
      trigger:node('join','Join',{}),stops:[],
    };
    const loop = (id,repeatMode,name,operator,operand,body) =>
      node(id,'Repeat',{repeatMode,limit:2,check:'A variable',variable:name,operator,operand},body);
    const logical = (await api({action:'save',id:logicId,macro:{...base,steps:[
      put('start','a',0),
      loop('while','While','a','<','1',[put('inc','a',1)]),
      put('before','b',0),
      loop('until','Until','b','=','1',[put('ready','b',1)]),
    ]}})).macro;
    const checked = await terminal(await test('BotMC-Lokal',logicId));
    assert.equal(checked.state,'Completed',checked.log.join(' → '));
    assert.equal(countRounds(checked),2);
    const endless = structuredClone(logical);
    endless.steps[3].body = [put('ready','b',0)];
    await api({action:'save',id:logicId,macro:endless});
    const bounded = await terminal(await test('BotMC-Lokal',logicId));
    assert.equal(bounded.state,'Failed');
    assert.match(bounded.log.at(-1),/Batas iterasi/);
    console.log('PASS Repeat While and Until, including bounded failure');

    const client = lab.instance.session.bot;
    assert.ok(collect(client,{collection:'Inventory items',filter:'iron_pickaxe',limit:1})[0]?.slot===37);
    assert.equal(collect(client,{collection:'Blocks in range',filter:'obsidian',radius:5,limit:1})[0]?.value,'0 64 2');
    assert.deepEqual(collect(client,{collection:'Input lines',lines:'one\r\n\n two \n three',limit:2}),['one','two']);
    const visitor = await lab.events.nearby();
    await until(()=>client.entities[301] && client.entities[302]);
    assert.deepEqual(collect(client,{collection:'Nearby players',filter:'Visitor',radius:5,limit:1}).map(v=>v.name),[visitor]);
    assert.deepEqual(collect(client,{collection:'Nearby entities',filter:'zombie',radius:5,limit:1}).map(v=>v.name),['zombie']);
    console.log('PASS For each inventory, blocks, players, entities and input collection bounds');

    const claim = createTaskLocks();
    const signal = new AbortController().signal;
    const release = await claim('timeout-test',5,signal);
    await assert.rejects(claim('timeout-test',.05,signal),/Timeout menunggu giliran/);
    const pending = claim('timeout-test',5,signal);
    release();
    const next = await pending;
    next();
    console.log('PASS Timeout removes the waiter and allows a later task to acquire the lock');
  } finally { lab.close(); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
