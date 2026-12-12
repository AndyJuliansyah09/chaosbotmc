'use strict';
const assert = require('node:assert/strict');
const {setTimeout:sleep} = require('node:timers/promises');
const {mkdtempSync} = require('node:fs');
const {join} = require('node:path');
process.env.MACRO_LAB_PORT = '0';
process.env.MACRO_LAB_DB = join(mkdtempSync(join(require('node:os').tmpdir(),'botmc-shop-')),'test.sqlite');
const {startLab} = require('./macro-lab.cjs');

(async()=>{
  const lab = await startLab();
  try {
    const id='shop-local';
    async function api(body) {
      const result = await lab.api(body);
      assert.equal(result.status,200,JSON.stringify(result));
      return result;
    }
    async function until(get) {
      for (let i=0;i<160;i++) {
        const value=await get();
        if(value) return value;
        await sleep(35);
      }
      assert.fail('Timeout · '+JSON.stringify((await api()).runs.slice(0,2)));
    }
    async function terminal(runId) {
      return until(async()=> (await api()).runs.find(run=>run.id===runId && run.finish));
    }
    const test = () => api({action:'test',id,bot:'BotMC-Lokal'}).then(value=>value.runs[0]);
    const macro = (await api()).macros.find(m=>m.id===id);
    const completed = await terminal(await test());
    assert.equal(completed.state,'Completed',completed.log.join(' → '));
    assert.deepEqual(lab.commands,['/shop']);
    assert.equal(lab.shop.clicks.length,1);
    assert.equal(lab.shop.clicks[0].slot,22);
    assert.deepEqual(lab.shop.closes,[lab.shop.clicks[0].id]);
    assert.match(completed.log.join(' '),/loot terjual.*Window ditutup/);
    const chatCooldownRemaining = lab.instance.chatCooldownRemaining.bind(lab.instance);
    let earlyWake = false;
    // Simulate the scheduler waking while the actual send rate limit still applies.
    lab.instance.chatCooldownRemaining = now => {
      const remaining = chatCooldownRemaining(now);
      if (now === undefined && !earlyWake && remaining > 25) {
        earlyWake = true;
        return 1;
      }
      return remaining;
    };
    const armed = (await api({id,action:'save',macro:{...macro,auto:true}})).macro;
    lab.instance.lastChatSend = Date.now();
    lab.events.fill();
    await until(async()=> (await api()).runs.find(run=>run.macro===id && run.mode==='Auto' && run.state==='Completed'));
    assert.ok(earlyWake,'Auto must recheck the rate limit after an early wake');
    lab.instance.chatCooldownRemaining = chatCooldownRemaining;
    assert.equal(lab.shop.clicks.length,2);
    assert.equal(lab.shop.closes.length,2);
    console.log('PASS /shop → Window opens → slot 22: Test & Auto, chat konfirmasi, paket close_window');
    let current = (await api({id,action:'save',macro:{...armed,auto:false}})).macro;
    async function configure(variant, opts={}) {
      await lab.events.rejoin();
      const changed=structuredClone(current);
      changed.steps[0].config.text='/shop '+variant;
      changed.steps[1].config.timeout=1;
      changed.steps[2].config.timeout=1;
      if (opts.slot != null) changed.steps[2].config.slot=opts.slot;
      if (opts.result != null) changed.steps[2].config.result=opts.result;
      current=(await api({id,action:'save',macro:changed})).macro;
    }
    for (const [variant,opts,error] of [
      ['wrong-title',{},/menunggu window/],
      ['wrong-item',{},/item pada slot 22 tidak cocok/],
      ['good',{slot:27},/slot berada di luar menu/],
    ]) {
      await configure(variant,opts);
      const failed = await terminal(await test());
      assert.equal(failed.state,'Failed');
      assert.match(failed.log.at(-1),error);
      assert.equal(lab.shop.clicks.length,2);
    }
    await configure('silent',{slot:22});
    const pending = await test();
    await until(async()=> (await api()).runs.find(run=>run.id===pending && run.log.includes('Wait for')));
    await api({id,action:'stop'});
    assert.equal((await terminal(pending)).state,'Stopped');
    assert.equal(lab.shop.clicks.length,2);
    await configure('no-confirm');
    const uncertain = await terminal(await test());
    assert.equal(uncertain.state,'Failed');
    assert.match(uncertain.log.at(-1),/hasil klik belum diketahui/);
    assert.equal(lab.shop.clicks.length,3);
    assert.equal(lab.shop.closes.length,2);
    await configure('server-close',{result:''});
    const closed = await terminal(await test());
    assert.equal(closed.state,'Completed',closed.log.join(' → '));
    assert.match(closed.log.at(-1),/sudah ditutup server/);
    assert.equal(lab.shop.clicks.length,4);
    assert.equal(lab.shop.closes.length,2);
    console.log('PASS title/item/slot salah, Stop saat Wait for, timeout konfirmasi tanpa klik ulang, server sudah menutup window');

    await configure('good',{result:'Fixture shop: loot terjual.'});
    const conditional = (await api({id,action:'save',macro:{...current,steps:[
      {id:'bag-check',type:'If',config:{check:'Inventory full',capacity:'No empty slot'},yes:current.steps,no:[]},
    ]}})).macro;
    const empty = await terminal(await test());
    assert.equal(empty.state,'Completed');
    assert.ok(empty.log.includes('No'));
    assert.equal(lab.shop.clicks.length,4);
    lab.events.fill();
    await until(()=>lab.instance.session.bot.inventory.slots[10]);
    const full = await terminal(await test());
    assert.equal(full.state,'Completed',full.log.join(' → '));
    assert.ok(full.log.includes('Yes'));
    assert.equal(lab.shop.clicks.length,5);
    assert.equal(lab.shop.closes.length,3);

    lab.events.empty();
    await until(()=>!lab.instance.session.bot.inventory.slots[10]);
    await api({id,action:'save',macro:{...conditional,auto:true,
      trigger:{...conditional.trigger,config:{...conditional.trigger.config,cooldown:0}},
      stops:[{id:'nearby',type:'Player appears',config:{radius:4}}],
      steps:[{id:'before-shop',type:'Wait',config:{seconds:4}},...conditional.steps],
    }});
    const commandCount = lab.commands.length;
    // Let the armed inventory trigger observe empty before the next full transition.
    await sleep(350);
    lab.events.fill();
    const sale = await until(async()=> (await api()).runs.find(run=>run.macro===id && run.mode==='Auto' && run.state==='Running' && run.log.includes('Wait')));
    lab.events.nearby();
    const aborted = await terminal(sale.id);
    assert.equal(aborted.state,'Stopped');
    assert.ok(aborted.log.includes('Kondisi stop · Player appears'));
    assert.equal(lab.commands.length,commandCount);
    assert.equal(lab.shop.clicks.length,5);
    console.log('PASS Test Shop only with full bag; Auto stops before /shop when a player appears nearby');
  } finally { lab.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
