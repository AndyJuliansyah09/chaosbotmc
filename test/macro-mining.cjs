'use strict';
const assert = require('node:assert/strict');
const {setTimeout:sleep} = require('node:timers/promises');
const {mkdtempSync} = require('node:fs');
const {join} = require('node:path');
const {Vec3} = require('vec3');
process.env.MACRO_LAB_PORT = '0';
process.env.MACRO_LAB_DB = join(mkdtempSync(join(require('node:os').tmpdir(),'botmc-mining-')),'test.sqlite');
const {startLab} = require('./macro-lab.cjs');

(async()=>{
  const lab = await startLab();
  try {
    const id = 'mining-local';
    async function api(body) {
      const result = await lab.api(body);
      assert.equal(result.status,200,JSON.stringify(result));
      return result;
    }
    async function until(get) {
      for (let i=0;i<180;i++) {
        const value = await get();
        if (value) return value;
        await sleep(40);
      }
      assert.fail('Timeout · '+JSON.stringify((await api()).runs.slice(0,2)));
    }
    const test = () => api({action:'test',id,bot:'BotMC-Lokal'}).then(value=>value.runs[0]);
    const terminal = runId => until(async()=>(await api()).runs.find(run=>run.id===runId && run.finish));
    const packets = () => lab.mining.packets.map(p=>p.status);
    let macro = (await api()).macros.find(m=>m.id===id);
    const successful = await terminal(await test());
    assert.equal(successful.state,'Completed',successful.log.join(' → '));
    assert.match(successful.log.join(' '),/Item dipegang.*Klik kiri ditahan.*Blok ditambang.*Klik kiri dilepas/);
    assert.ok(lab.mining.selected.includes(1),'Hold item selected the iron pickaxe slot');
    assert.ok(lab.mining.broken>=2,'Holding repeats digs on replacement blocks · '+JSON.stringify({mining:lab.mining,log:successful.log}));
    assert.ok(lab.mining.packets.every(p=>p.x===0 && p.y===64 && p.z===2));
    const afterTest = packets().length;
    await sleep(300);
    assert.equal(packets().length,afterTest);
    console.log('PASS Test: equipped real hotbar, mined repeatedly and released');

    await lab.events.worn();
    await until(()=>lab.instance.session.bot.heldItem?.durabilityUsed===245);
    macro = (await api({action:'save',id,macro:{...macro,auto:true}})).macro;
    const beforeAuto = lab.mining.broken;
    await lab.events.player();
    const worn = await until(async()=>(await api()).runs.find(run=>run.macro===id && run.mode==='Auto' && run.finish));
    assert.equal(worn.state,'Stopped',worn.log.join(' → '));
    assert.match(worn.log.at(-1),/Tool durability · iron_pickaxe tersisa 4/);
    assert.equal(lab.mining.broken,beforeAuto+1,'Stopped on first block reaching threshold');
    assert.equal(lab.instance.session.bot.targetDigBlock,null);
    const afterAuto = packets().length;
    await sleep(450);
    assert.equal(packets().length,afterAuto);
    console.log('PASS Auto: actual player join and item damage packet stop mining at threshold');

    await lab.events.fresh();
    await lab.events.hard();
    await until(()=>lab.instance.session.bot.blockAt(new Vec3(0,64,2))?.name==='obsidian');
    macro = (await api({action:'save',id,macro:{...macro,auto:false}})).macro;
    const releaseOffset = packets().length;
    const release = await terminal(await test());
    assert.equal(release.state,'Completed',release.log.join(' → '));
    assert.deepEqual(packets().slice(releaseOffset),[0,1],'Release cancels a real pending dig');
    const stopOffset = packets().length;
    const stopping = await test();
    await until(()=>packets().slice(stopOffset).includes(0));
    await api({action:'stop',id});
    assert.equal((await terminal(stopping)).state,'Stopped');
    assert.deepEqual(packets().slice(stopOffset),[0,1]);
    console.log('PASS Release and dashboard Stop each send cancel dig');

    const short = structuredClone(macro);
    short.steps[1].config.maxHold = 1;
    short.steps[2].config.seconds = 2;
    macro = (await api({action:'save',id,macro:short})).macro;
    const expiryOffset = packets().length;
    const expiry = await terminal(await test());
    assert.equal(expiry.state,'Completed',expiry.log.join(' → '));
    assert.match(expiry.log.join(' '),/dilepas setelah batas waktu/);
    assert.deepEqual(packets().slice(expiryOffset),[0,1]);
    console.log('PASS hold timeout releases even while Wait is running');
  } finally { lab.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
