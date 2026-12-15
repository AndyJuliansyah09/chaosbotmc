'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {setTimeout:sleep} = require('node:timers/promises');
const {mkdtempSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {Vec3} = require('vec3');
const nbt = require('prismarine-nbt');
const {protectedItem,matchesItem} = require('../src/macro-items');
const {selectFood,eat} = require('../src/macro-eat');
const {calculate,readPrice} = require('../src/macro-values');
process.env.MACRO_LAB_PORT = '0';
process.env.MACRO_LAB_DB = join(mkdtempSync(join(tmpdir(),'botmc-afk-')),'test.sqlite');
const {startLab} = require('./macro-lab.cjs');

const step = (id,type,config={})=>({id,type,config});
const hold = (item,extra={})=>step('hold','Hold item',{item,hand:'Main hand',...extra});
const custom = nbt.comp({display:nbt.comp({Name:nbt.string('{"text":"§6Relik"}')}),CustomModelData:nbt.int(723)});
const forbidden = step('forbidden','Chat',{text:'/unexpected'});
const wait = seconds=>step('pause','Wait',{seconds});
const pos = new Vec3(2,64,1);
const place = step('place','Place block',{x:2,y:64,z:1,item:'dirt',world:'overworld',timeout:1});
const move = step('move','Move',{direction:'Forward',mode:'Walk',seconds:1});

async function until(get,label) {
  for (let i=0;i<260;i++) {
    const value=await get();
    if (value) return value;
    await sleep(25);
  }
  assert.fail(label);
}

test('calculation and price reject ambiguous or unsupported values',()=>{
  assert.equal(calculate('2 * ({{value}} + 2) / -3',()=>4),-4);
  assert.throws(()=>calculate('1/0',()=>1),/pembagian/);
  assert.throws(()=>calculate('2 ** 3'),/Calculation/);
  assert.throws(()=>calculate('abc()'),/Calculation/);
  const window={title:'Shop',inventoryStart:1,slots:[{name:'emerald',components:[
    {type:'lore',data:[nbt.string('Price $2,500.50')]},
  ]}]};
  const config={title:'Shop',slot:0,item:'emerald',locale:'en-US'};
  assert.equal(readPrice(window,config),2500.5);
  assert.throws(()=>readPrice(window,{...config,locale:'id-ID'}),/GUI price/);
  window.slots[0].components[0].data.push(nbt.string('Price $1'));
  assert.throws(()=>readPrice(window,config),/GUI price/);
});

test('component and plugin data are protected even when vanilla IDs match',()=>{
  const apple={name:'apple',count:2};
  const relic={...apple,components:[
    {type:'minecraft:custom_name',data:nbt.string('§6Relik')},
    {type:'minecraft:custom_model_data',data:{floats:[723]}},
  ]};
  assert.ok(matchesItem(relic,{item:'apple',customName:'Relik',modelData:'723'}));
  assert.ok(!matchesItem(relic,{item:'apple',modelData:724}));
  assert.ok(!matchesItem(relic,{item:'apple'},true));
  assert.ok(protectedItem({...apple,nbt:nbt.comp({PublicBukkitValues:nbt.comp({})})}));
  assert.ok(protectedItem({...apple,components:[{type:'custom_data',data:{}}]}));
  const client={inventory:{items:()=>[relic,apple]},registry:{foodsByName:{apple:{foodPoints:4}}}};
  assert.equal(selectFood(client),apple);
});

test('auto eat never displaces the active slot or custom equipment to make space',async ()=>{
  const food={name:'apple',slot:9,count:3};
  const slots=Array(46).fill(null);
  slots[9]=food;
  slots[36]={name:'dirt',count:64,stackSize:64};
  for(let i=37;i<45;i++) slots[i]={name:'dirt',count:64,stackSize:64,nbt:custom};
  const client={quickBarSlot:0,QUICK_BAR_START:36,heldItem:slots[36],
    inventory:{inventoryStart:9,slots,firstEmptySlotRange:()=>null},
    registry:{blocksByName:{dirt:{}},foodsByName:{apple:{}}}};
  await assert.rejects(eat(client,food,new AbortController().signal,()=>true),/hotbar kosong/);
  assert.equal(client.quickBarSlot,0);
  assert.equal(slots[9],food);
});

test('member actions wait for server evidence, respect custom items and survive a busy queue',async t=>{
  const lab=await startLab({physicsEnabled:true});
  t.after(()=>lab.close());
  const client=lab.instance.session.bot;
  const slot=i=>client.inventory.slots[i];
  async function api(body) {
    const result=await lab.api(body);
    assert.equal(result.status,200,JSON.stringify(result));
    return result;
  }
  async function save(id,steps,options={}) {
    const macro={id,name:id,auto:false,assignment:{mode:'explicit',bots:[lab.instance.name]},
      trigger:step('join','Join'),steps,stops:[],...options};
    return api({action:'save',id,macro});
  }
  const start=async id=>(await api({action:'test',id,bot:lab.instance.name})).runs[0];
  const end=id=>until(async()=> (await api()).runs.find(r=>r.id===id && r.finish),'finish '+id);
  async function run(id,steps,expected='Completed') {
    await save(id,steps);
    const result=await end(await start(id));
    assert.equal(result.state,expected,id+' · '+result.log.join(' → '));
    return result;
  }
  await until(()=>client.entity.onGround,'ground');
  await save('custom-event',[],{auto:true,trigger:step('event','Item appears',{item:'dirt',modelData:723,amount:2})});
  lab.events.rejectDig(true);
  const rejected=await run('reject-dig',[hold('iron_pickaxe'),step('dig','Left click once',{target:'0 64 2',reach:4}),forbidden],'Failed');
  assert.match(rejected.log.at(-1),/dikonfirmasi/);
  lab.events.rejectDig(false);
  await run('dig-ok',[hold('iron_pickaxe'),step('dig','Left click once',{target:'0 64 2',reach:4})]);
  assert.equal(lab.mining.broken,1);
  lab.events.stock({9:['iron_helmet',1,custom],10:['dirt',3],36:['dirt',2,custom],37:['dirt',4],
    38:['apple',2,custom],39:['apple',3]});
  await until(()=>slot(37)?.name==='dirt','custom inventory');
  await until(async()=> (await api()).runs.some(r=>r.macro==='custom-event' && r.state==='Completed'),'custom item event');
  const choices=(await api({action:'items',bot:lab.instance.name})).items;
  assert.deepEqual(choices.find(row=>row.slot===9),{item:'iron_helmet',slot:9,modelData:723,customName:'Relik',protected:true});
  await run('hold-relic',[hold('dirt',{customName:'Relik',modelData:'723'})]);
  assert.equal(client.quickBarSlot,0);
  await run('wrong-relic',[hold('dirt',{modelData:724}),forbidden],'Failed');
  await run('place-custom',[place,forbidden],'Failed');
  const condition={...step('check','If',{check:'Slot holds item',slot:9,item:'iron_helmet',customName:'Relik',modelData:723}),yes:[],no:[forbidden]};
  const checked=await run('custom-condition',[condition]);
  assert.ok(checked.log.includes('Yes'));
  await run('sell-custom',[step('sell','Chat',{text:'/sell all'})],'Failed');
  await run('place-ok',[hold('dirt'),place]);
  assert.equal(client.blockAt(pos).name,'dirt');
  assert.equal(slot(37).count,3);
  assert.equal(lab.placements.length,1);
  await run('place-occupied',[place,forbidden],'Failed');
  assert.equal(lab.placements.length,1);
  lab.events.changeBlock(pos,'air');
  await until(()=>client.blockAt(pos)?.name==='air','cleared');
  lab.events.rejectPlace(true);
  await run('place-denied',[place,forbidden],'Failed');
  lab.events.rejectPlace(false);
  lab.events.noStockUpdate(true);
  await run('place-no-stock',[place,forbidden],'Failed');
  assert.equal(lab.placements.length,3,'no automatic retry');
  assert.equal(client.listenerCount('macroServerBlock'),0);
  await run('enable',[step('eat','Enable auto eat',{food:14})]);
  await save('busy',[wait(3)]);
  const active=await start('busy');
  await start('busy');
  lab.events.feeding(8);
  await until(()=>lab.inventoryPackets.meals.length && client.food===20 && slot(39)?.count===2,'meal and inventory sync during the queue');
  assert.equal(lab.inventoryPackets.meals[0].slot,39);
  assert.equal(slot(38).count,2);
  assert.equal(slot(39).count,2);
  assert.equal((await api()).runs.find(r=>r.id===active).state,'Running');
  await api({action:'stop',id:'busy'});
  await end(active);
  await run('drop-safe',[step('drop','Drop all',{dropMode:'All inventory'})]);
  assert.deepEqual(lab.inventoryPackets.drops.map(d=>d.slot),[10,37,39]);
  assert.ok(slot(9) && slot(36) && slot(38));

  const full=Object.fromEntries(Array.from({length:36},(_,i)=>[9+i,['dirt',64,custom]]));
  full[9]=['apple',3];
  full[36]=['diamond_sword',1,custom];
  full[37]=['iron_helmet',1,custom];
  full[44]=['cobblestone',12];
  lab.events.stock(full);
  await until(()=>slot(44)?.name==='cobblestone','packed hotbar');
  const previous=client.quickBarSlot;
  lab.events.feeding(7);
  await until(()=>lab.inventoryPackets.meals.length===2 && client.food===20 &&
    client.quickBarSlot===previous && slot(44)?.count===2,'meal from full bag');
  assert.equal(slot(9).name,'cobblestone');
  assert.equal(slot(9).count,12);
  assert.equal(client.inventory.selectedItem,null);
  assert.ok(matchesItem(slot(36),{item:'diamond_sword',customName:'Relik',modelData:723}));
  assert.ok(matchesItem(slot(37),{item:'iron_helmet',customName:'Relik',modelData:723}));
  assert.equal(lab.inventoryPackets.moves.filter(click=>click.mode===2).length,1);
  lab.events.teleport(6.5,64,5.65);
  lab.events.changeBlock(new Vec3(6,64,6),'stone');
  await until(()=>client.entity.position.x===6.5 && client.entity.onGround,'wall');
  await run('blocked',[move,forbidden],'Failed');
  assert.equal(client.getControlState('forward'),false);
  lab.events.teleport(6.5,64,15.5);
  await until(()=>client.entity.position.z===15.5 && client.entity.onGround,'edge');
  await run('ledge',[move,forbidden],'Failed');
  assert.equal(client.getControlState('forward'),false);
  assert.deepEqual(lab.commands,[]);
  await run('price',[
    step('shop','Chat',{text:'/shop price'}),
    step('seen','Wait for',{check:'Window opens',title:'Shop',timeout:3,onTimeout:'Fail'}),
    step('read','Set variable',{name:'price',source:'GUI price',valueType:'Number',title:'Shop',slot:22,item:'emerald',locale:'id-ID'}),
    step('calc','Set variable',{name:'total',source:'Calculation',valueType:'Number',expression:'{{price}} * 2'}),
    {...step('valid','If',{check:'A variable',variable:'total',operator:'=',operand:2501}),yes:[],no:[forbidden]},
    step('sale','Use GUI',{title:'Shop',slot:22,item:'emerald',click:'Left click',result:'loot terjual',timeout:3}),
    step('income','Record income',{variable:'price'}),
    step('close','Close GUI',{title:'Shop'}),
  ]);
  assert.deepEqual(lab.commands,['/shop price']);
  const ledger=await api({action:'stats',bot:lab.instance.name});
  assert.equal(ledger.rows.find(row=>row.metric==='income')?.value,1250.5);

  // A single Auto run must work after a reconnect, with no Test or manual input.
  await lab.events.rejoin();
  const fresh=lab.instance.session.bot;
  assert.equal(typeof lab.instance.session.stopMacros,'function','runner attaches synchronously on session readiness');
  lab.events.stock({36:['dirt',2],37:['iron_pickaxe',1],38:['apple',2]});
  lab.events.feeding(9);
  await until(()=>fresh.entity.onGround && fresh.food===9 && fresh.inventory.slots[38]?.count===2,'new session');
  await save('afk-route',[
    step('policy','Enable auto eat',{food:14}),
    step('strafe','Move',{direction:'Left',mode:'Walk',seconds:1}),
    step('near','Walk to',{x:1.5,y:64,z:.5,tolerance:.4,timeout:4}),
    step('tool','Hold item',{item:'iron_pickaxe',hand:'Main hand'}),
    step('dig','Left click once',{target:'0 64 2',reach:4}),
    hold('dirt'),place,wait(1),
  ],{auto:true,trigger:step('visitor','Player joins',{player:'Visitor'})});
  const startPositions=lab.actionPackets.position.length;
  lab.events.player();
  const route=await until(async()=> (await api()).runs.find(r=>r.macro==='afk-route' && r.finish),'Auto route');
  assert.equal(route.mode,'Auto');
  assert.equal(route.state,'Completed',route.log.join(' → '));
  assert.ok(lab.actionPackets.position.slice(startPositions).some(p=>p.x>3));
  assert.equal(lab.mining.broken,2);
  assert.equal(fresh.blockAt(pos).name,'dirt');
  assert.equal(fresh.inventory.slots[36].count,1);
  assert.equal(fresh.inventory.slots[38].count,1);
  assert.equal(fresh.food,20);
  assert.equal(fresh.heldItem.name,'dirt');
  assert.equal(fresh.getControlState('forward'),false);
  assert.equal(fresh.getControlState('left'),false);
  assert.equal(fresh.listenerCount('macroServerBlock'),0);
});
