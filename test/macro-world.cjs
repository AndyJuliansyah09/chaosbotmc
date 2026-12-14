'use strict';
const assert = require('node:assert/strict');
const {mkdtempSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {setTimeout:sleep} = require('node:timers/promises');

process.env.MACRO_LAB_PORT = '0';
process.env.MACRO_LAB_DB = join(mkdtempSync(join(tmpdir(),'botmc-world-')),'test.sqlite');
const {startLab} = require('./macro-lab.cjs');

const condition = (id,check,config) => ({id,type:'If',config:{check,...config},yes:[],no:[]});

async function main() {
  const lab = await startLab();
  try {
    async function api(body) {
      const result = await lab.api(body);
      assert.equal(result.status,200,JSON.stringify(result));
      return result;
    }
    async function until(read) {
      for (let attempt=0;attempt<120;attempt++) {
        const result = await read();
        if (result) return result;
        await sleep(35);
      }
      assert.fail(JSON.stringify((await api()).runs.slice(0,3)));
    }
    const client = lab.instance.session.bot;
    const player = lab.events.player();
    lab.events.time(23500);
    await until(()=>client.players[player] && client.time.timeOfDay === 23500 && client.blockAt(client.entity.position.offset(0,-1,0))?.name === 'stone');
    assert.equal(client.players[player].entity,undefined,'the online check must work even without a tracked entity');
    const id = 'world-checks';
    const spot = {x:.5,y:64,z:.5,radius:0,world:'minecraft:overworld'};
    const macro = {id,name:id,auto:false,assignment:{mode:'allAccessible',bots:[]},stops:[],
      trigger:{id:'join',type:'Player joins',config:{player:'Visitor'}},steps:[
        condition('online','Player is online',{player:player.toUpperCase()}),
        condition('partial','Player is online',{player:'Visit'}),
        condition('near','Near a spot',spot),
        condition('far','Near a spot',{...spot,x:3,radius:1}),
        condition('different-world-spot','Near a spot',{...spot,world:'the_nether'}),
        condition('world','In a world',{world:'minecraft:overworld'}),
        condition('different-world','In a world',{world:'minecraft:the_nether'}),
        condition('wrap','Time of day',{fromTick:23000,toTick:2000}),
        condition('day','Time of day',{fromTick:4000,toTick:6000}),
        condition('stone','Block in range',{block:'minecraft:stone',radius:3}),
        condition('obsidian','Block in range',{block:'obsidian',radius:3}),
        condition('short-range','Block in range',{block:'obsidian',radius:1}),
        {id:'loop',type:'Repeat',config:{repeatMode:'Until',limit:1,check:'In a world',world:'overworld'},body:[]},
      ]};
    for (const [index,key,value] of [[2,'radius',129],[5,'world','bad world'],[7,'fromTick',24000],[9,'radius',33]]) {
      const invalid = structuredClone(macro);
      invalid.steps[index].config[key] = value;
      assert.equal((await lab.api({action:'save',id,macro:invalid})).status,400);
    }
    const saved = (await api({action:'save',id,macro})).macro;
    assert.deepEqual((await api()).macros.find(entry=>entry.id===id).steps,macro.steps);
    const [runId] = (await api({action:'test',id,bot:'BotMC-Lokal'})).runs;
    const terminal = predicate => until(async()=> (await api()).runs.find(run=>run.macro===id && run.finish && predicate(run)));
    const test = await terminal(run=>run.id===runId);
    const branches = run => run.log.filter(line=>line==='Yes' || line==='No');
    assert.equal(test.state,'Completed',test.log.join(' → '));
    assert.deepEqual(branches(test),['Yes','No','Yes','No','No','Yes','No','Yes','No','Yes','No','No']);
    await api({action:'save',id,macro:{...saved,auto:true}});
    lab.events.time(4000);
    lab.events.hard();
    await until(()=>client.time.timeOfDay === 4000 && client.blockAt(client.entity.position.offset(0,0,2))?.name === 'obsidian');
    lab.events.player();
    const auto = await terminal(run=>run.mode==='Auto');
    assert.equal(auto.state,'Completed',auto.log.join(' → '));
    assert.deepEqual(branches(auto),['Yes','No','Yes','No','No','Yes','No','No','Yes','Yes','Yes','No']);
    console.log('PASS 5 world/player If checks: save, reload, Test, Auto, midnight wrap, radius and dimension mismatch, and Repeat Until');
  } finally { lab.close(); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
