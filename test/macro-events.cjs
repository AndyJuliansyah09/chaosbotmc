'use strict';
const assert = require('node:assert/strict');
const {once} = require('node:events');
const {mkdtempSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {setTimeout:sleep} = require('node:timers/promises');

process.env.MACRO_LAB_PORT = '0';
process.env.MACRO_LAB_DB = join(mkdtempSync(join(tmpdir(),'botmc-events-')),'test.sqlite');
const {startLab} = require('./macro-lab.cjs');

const node = (id,type,config) => ({id,type,config});
const wait = node('wait','Wait',{seconds:5});

async function main() {
  const lab = await startLab();
  try {
    const client = lab.instance.session.bot;
    async function api(body) {
      const result = await lab.api(body);
      assert.equal(result.status,200,JSON.stringify(result));
      return result;
    }
    async function until(read) {
      for (let attempt=0;attempt<125;attempt++) {
        const result = await read();
        if (result) return result;
        await sleep(40);
      }
      assert.fail(JSON.stringify((await api()).runs.slice(0,6)));
    }
    async function runs(id) { return (await api()).runs.filter(run=>run.macro===id); }
    const find = (id,state) => until(async()=> (await runs(id)).find(run=>run.state===state));
    const remove = id => api({id,action:'delete'});
    const test = id => api({id,action:'test',bot:'BotMC-Lokal'});
    const save = (id, type, config, steps, stops = [], auto = true) => api({id,action:'save',macro:{
      id,name:id,auto,trigger:node('trigger',type,config),steps,stops,assignment:{mode:'allAccessible',bots:[]},
    }});
    const menu = {title:'Shop',windowType:'generic_9x3'};
    async function open(variant) {
      const opened = once(client,'windowOpen',{signal:AbortSignal.timeout(5000)});
      lab.events.shop(variant);
      await opened;
    }
    async function close() {
      lab.events.closeshop();
      await until(()=>!client.currentWindow);
    }
    await save('window-auto','Window opens',menu,[
      node('wait','Wait for',{...menu,check:'Window opens',timeout:2,onTimeout:'Fail'}),
      node('click','Use GUI',{...menu,slot:22,item:'emerald',click:'Left click',result:'Fixture shop: loot terjual.',timeout:2}),
      node('close','Close GUI',menu),
    ]);
    await open('wrong-title');
    await close();
    assert.equal((await runs('window-auto')).length,0);
    await open('good');
    const sold = await find('window-auto','Completed');
    assert.equal(sold.mode,'Auto');
    assert.equal(lab.shop.clicks.length,1);
    assert.equal(lab.shop.closes.length,1);

    await save('blocker','Join',{},[wait],[],false);
    await test('blocker');
    await find('blocker','Running');
    await open('good');
    await find('window-auto','Queued');
    await close();
    await open('wrong-title');
    await api({id:'blocker',action:'stop'});
    const obsolete = await find('window-auto','Interrupted');
    assert.match(obsolete.log.at(-1),/Menu pemicu sudah tertutup atau diganti/);
    assert.equal(lab.shop.clicks.length,1);
    await close();
    await remove('window-auto');

    await save('window-stop','Join',{},[wait], [node('stop','Window opens',menu)],false);
    await test('window-stop');
    await find('window-stop','Running');
    await open('wrong-title');
    await close();
    assert.ok((await runs('window-stop')).some(run=>run.state==='Running'));
    await open('good');
    assert.ok((await find('window-stop','Stopped')).log.includes('Kondisi stop · Window opens'));
    await close();
    assert.equal(client.currentWindow,null);
    console.log('PASS Window opens: matching Auto sale, filtered Test stop, stale queued menu skipped');

    const item = {item:'minecraft:cobblestone',amount:2};
    async function loot(count,slot = 9) {
      lab.events.loot(count,slot);
      await until(()=> (client.inventory.slots[slot]?.count || 0) === count);
    }
    for (const type of ['Item appears','Item disappears']) {
      const increasing = type === 'Item appears';
      const id = increasing ? 'loot-appears' : 'loot-disappears';
      await loot(increasing ? 0 : 5);
      await sleep(80);
      await save(id,type,item,[]);
      await loot(increasing ? 1 : 4);
      await loot(increasing ? 1 : 4,19);
      await sleep(120);
      assert.equal((await runs(id)).length,0,'subthreshold change and slot move must be ignored');
      await loot(increasing ? 3 : 2,19);
      assert.equal((await find(id,'Completed')).mode,'Auto');
      await remove(id);
      const stopId = id+'-stop';
      await save(stopId,'Join',{},[wait],[node('stop',type,item)],false);
      await test(stopId);
      await find(stopId,'Running');
      await loot(increasing ? 5 : 0,19);
      assert.ok((await find(stopId,'Stopped')).log.includes('Kondisi stop · '+type));
      assert.equal((await runs(stopId)).length,1);
    }
    console.log('PASS Item appears/disappears: Auto and Test stop, delta threshold and stack relocation');
  } finally { lab.close(); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
