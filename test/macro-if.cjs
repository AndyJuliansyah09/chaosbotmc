'use strict';
const assert = require('node:assert/strict');
const {mkdtempSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {setTimeout:sleep} = require('node:timers/promises');

process.env.MACRO_LAB_PORT = '0';
process.env.MACRO_LAB_DB = join(mkdtempSync(join(tmpdir(),'botmc-if-')),'test.sqlite');
const {startLab} = require('./macro-lab.cjs');

const step = (id,type,config) => ({id,type,config});
const condition = (id,check,config,yes = []) => ({...step(id,'If',{check,...config}),yes,no:[]});

async function main() {
  const lab = await startLab();
  try {
    async function api(body) {
      const result = await lab.api(body);
      assert.equal(result.status,200,JSON.stringify(result));
      return result;
    }
    async function until(read) {
      for (let attempt=0;attempt<140;attempt++) {
        const result = await read();
        if (result) return result;
        await sleep(50);
      }
      assert.fail(JSON.stringify((await api()).runs.slice(0,3)));
    }
    const id = 'inventory-and-window-checks';
    const menu = {title:'Shop',windowType:'generic_9x3'};
    const item = {item:'minecraft:dirt'};
    const sellCheck = {...menu,slot:22,item:'minecraft:emerald',amount:1};
    const macro = {
      id,name:'Inventory and Window checks',auto:false,assignment:{mode:'allAccessible',bots:[]},
      trigger:step('join','Player joins',{player:'Visitor'}),stops:[],steps:[
        step('equip','Hold item',{item:'iron_pickaxe',hand:'Main hand'}),
        condition('has','Has an item',{...item,minimum:65}),
        condition('gone','Item is gone',item),
        condition('inventory-item','Slot holds item',{...item,slot:10,amount:64}),
        condition('inventory-empty','Slot is empty',{slot:10}),
        condition('inventory-out-of-range','Slot is empty',{slot:46}),
        condition('worn','Tool is worn',{item:'iron_pickaxe',hand:'Main hand',remaining:5}),
        condition('closed','Window is open',menu),
        step('shop','Chat',{text:'/shop'}),
        step('wait','Wait for',{...menu,check:'Window opens',timeout:4,onTimeout:'Fail'}),
        condition('open','Window is open',menu),
        condition('window-empty','Window slot is empty',{...menu,slot:0}),
        condition('window-filled','Window slot is empty',{...menu,slot:22}),
        condition('window-player-inventory','Window slot is empty',{...menu,slot:27}),
        condition('wrong-title','Window slot holds item',{...sellCheck,title:'Other Menu'}),
        condition('wrong-type','Window is open',{...menu,windowType:'generic_9x6'}),
        condition('amount-too-high','Window slot holds item',{...sellCheck,amount:2}),
        condition('shop-item','Window slot holds item',sellCheck,[
          step('sell','Use GUI',{...menu,slot:22,item:'emerald',click:'Left click',result:'Fixture shop: loot terjual.',timeout:4}),
        ]),
        step('close','Close GUI',menu),
        condition('closed-slot','Window slot is empty',{...menu,slot:0}),
      ],
    };
    const invalid = structuredClone(macro);
    invalid.steps.find(node=>node.id==='has').config.minimum = 0;
    assert.equal((await lab.api({action:'save',id,macro:invalid})).status,400);
    const saved = (await api({action:'save',id,macro})).macro;
    assert.deepEqual((await api()).macros.find(entry=>entry.id===id).steps,macro.steps);

    const [runId] = (await api({action:'test',id,bot:'BotMC-Lokal'})).runs;
    const terminal = async predicate => until(async()=> (await api()).runs.find(run=>run.macro===id && run.finish && predicate(run)));
    const branches = run => run.log.filter(line=>line==='Yes' || line==='No');
    const test = await terminal(run=>run.id===runId);
    assert.equal(test.state,'Completed',test.log.join(' → '));
    const gui = ['Yes','Yes','No','No','No','No','No','Yes','No'];
    assert.deepEqual(branches(test),['No','Yes','No','Yes','No','No','No',...gui]);
    assert.equal(lab.shop.clicks.length,1);

    await api({action:'save',id,macro:{...saved,auto:true}});
    lab.events.fill();
    lab.events.worn();
    const client = lab.instance.session.bot;
    await until(()=>client.inventory.slots[10] && client.heldItem?.durabilityUsed===245);
    lab.events.player();
    const auto = await terminal(run=>run.mode==='Auto');
    assert.equal(auto.state,'Completed',auto.log.join(' → '));
    assert.deepEqual(branches(auto),['Yes','No','Yes','No','No','Yes','No',...gui]);
    assert.equal(lab.shop.clicks.length,2);
    assert.equal(lab.shop.closes.length,2);
    console.log('PASS 8 If checks: save, reload, Yes/No, Test and Auto with inventory, wear and guarded Shop sale');
  } finally { lab.close(); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
