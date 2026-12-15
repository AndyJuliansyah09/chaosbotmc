'use strict';

// Always use the isolated Node session store, even from a hybrid worker shell.
delete process.env.BOTMC_BACKEND_TOKEN;

const { createServer } = require('node:http');
const { randomBytes, randomUUID } = require('node:crypto');
const { EventEmitter, once } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');
const path = require('node:path');
const { Readable } = require('node:stream');
const protocol = require('minecraft-protocol');
const mineflayer = require('mineflayer');
const { Vec3 } = require('vec3');
const nbt = require('prismarine-nbt');
const { BotInstance } = require('../src/manager');
const { startWeb } = require('../src/web');

const version = '1.20.1';
const game = require('minecraft-data')(version);
const Chunk = require('prismarine-chunk')(version);
const host = '127.0.0.1';
const httpHost = process.env.MACRO_LAB_HTTP_IPV6 === '1' ? '::1' : host;
const httpAuthority = httpHost === '::1' ? '[::1]' : httpHost;
const botName = 'BotMC-Lokal';
const localPath = '/member?view=macros';
const port = Number(process.env.MACRO_LAB_PORT || 4185);
const file = process.env.MACRO_LAB_DB || path.join(__dirname, '..', '..', 'macro-lab-data', 'local.sqlite');
const owner = { id:'macro-lab', menu:'member', revision:0 };
const token = randomBytes(24).toString('hex');

async function startLab({twoBots = process.env.MACRO_LAB_TWO_BOTS === '1',physicsEnabled = false} = {}) {
  const fixture = protocol.createServer({version, host, port:0, 'online-mode':false});
  const hub = new EventEmitter();
  const store = {
    setDisasterWhitelist() {},
    logEvent(event) { hub.emit('event',event); },
    readChatDay: () => [],
  };
  function localBot(name,username) {
    return new BotInstance({name,owner:owner.id,mode:'eco',auth:'offline',username,
      lobby:{enabled:true,hotbar:4,slot:11}},{
      server:{host,version},limits:{maxViewDistance:3},hub,store,
    });
  }
  const instance = localBot(botName,'MacroLocal');
  const partner = twoBots ? localBot('BotMC-Rekan','MacroPartner') : null;
  const localBots = partner ? [instance,partner] : [instance];
  const manager = { list:localBots, get:name => localBots.find(bot=>bot.name === name) };
  const commands = [];
  const actionPackets = {look:[],sneak:[],sprint:[],position:[]};
  const signs = {clicks:[],writes:[],uses:[],releases:[]};
  const inventoryPackets = {drops:[],swaps:[],moves:[],meals:[],hits:[]};
  const signTargets = new Map();
  const shop = {clicks:[], closes:[], sales:[], trace:[]};
  const mining = {packets:[], swings:[], selected:[], broken:0};
  const placements = [];
  const offsets = [[0,-1,0],[0,1,0],[0,0,-1],[0,0,1],[-1,0,0],[1,0,0]];
  const minePosition = new Vec3(0,64,2);
  const stoneState = game.blocksByName.stone.defaultState;
  const maxDurability = game.itemsByName.iron_pickaxe.maxDurability;
  let miningBlock = stoneState;
  const miners = new Map();
  function tool(durability = miners.get(client)?.durability) {
    return durability > 0 ? {present:true,itemId:game.itemsByName.iron_pickaxe.id,itemCount:1,
      nbtData:nbt.comp({Damage:nbt.int(maxDurability-durability)})} : empty;
  }
  function block(connection, value) {
    miningBlock = value;
    for (const player of miners.keys()) {
      if (!player.ended) player.write('block_change',{location:minePosition,type:value});
    }
  }
  function updateTool(remaining, connection = client) {
    miners.get(connection).durability = remaining;
    connection.write('set_slot',{windowId:0,stateId:++stateId,slot:37,item:tool(remaining)});
  }
  let client, minecraft, stateId = 0, visitor, visitorCounter = 0, hp = 20;
  let windowId = 0;
  const empty = {present:false};
  const filler = {present:true,itemId:game.itemsByName.dirt.id,itemCount:64,nbtData:undefined};
  function playerSlots(state) {
    if (state.customInventory) return state.customInventory;
    return Array.from({length:46},(_,slot)=>{
      if (slot === 37 && state.durability > 0) return tool(state.durability);
      if (slot === (state.lootSlot ?? 9) && state.loot) return {present:true,itemId:game.itemsByName.cobblestone.id,itemCount:state.loot,nbtData:undefined};
      return state.bagFull && slot>=9 && slot<=44 ? filler : empty;
    });
  }
  function sendInventory(connection) {
    const state = miners.get(connection);
    const items = playerSlots(state);
    if (state.menu) {
      const button = {present:true,itemId:game.itemsByName[state.menu.variant === 'wrong-item' ? 'dirt' : 'emerald'].id,itemCount:1,nbtData:undefined};
      if (state.menu.variant==='price') {
        button.nbtData=nbt.comp({display:nbt.comp({Lore:nbt.list(nbt.string([JSON.stringify({text:'Harga: Rp 1.250,50'})]))})});
      }
      const menuSlots = Array.from({length:27},(_,slot)=>slot===22 ? button : empty);
      connection.write('window_items',{windowId:state.menu.id,stateId:++stateId,items:[...menuSlots,...items.slice(9,45)],carriedItem:empty});
    } else connection.write('window_items',{windowId:0,stateId:++stateId,items,carriedItem:state.cursor ?? empty});
  }
  function openShop(connection, variant) {
    if (!miners.has(connection) || connection.ended) return;
    const state = miners.get(connection);
    windowId = windowId % 100 + 1;
    state.menu = {id:windowId,variant,sold:false};
    connection.write('open_window',{windowId,inventoryType:2,
      windowTitle:JSON.stringify({text:variant==='wrong-title'?'Other Menu':'Shop'})});
    sendInventory(connection);
  }
  const events = {};
  function health(value) {
    hp = value;
    client.write('update_health',{health:value,food:20,foodSaturation:5});
  }
  function inventory(full, connection = client) {
    const state = miners.get(connection);
    state.bagFull = full;
    if (!full) state.loot = 0;
    sendInventory(connection);
  }
  function join() {
    visitor = {uuid:randomUUID(),name:'Visitor'+(++visitorCounter)};
    for (const player of miners.keys()) {
      if (!player.ended) player.write('player_info',{action:{add_player:true,update_listed:true},
        data:[{...visitor,player:{name:visitor.name,properties:[]},listed:1}]});
    }
    return visitor.name;
  }
  async function chat(text = 'hello macro') {
    if (!visitor) { join(); await sleep(100); }
    client.write('player_chat',{senderUuid:visitor.uuid,index:0,plainMessage:text,
      timestamp:BigInt(Date.now()),salt:0n,previousMessages:[],filterType:0,
      type:0,networkName:JSON.stringify({text:visitor.name})});
  }
  fixture.on('playerJoin', connection => {
    const primary = connection.username === instance.cfg.username;
    if (primary) {
      client = connection;
      visitor = undefined;
    }
    const actor = primary ? botName : partner?.name;
    const state = {selected:0,durability:maxDurability,loot:0,bagFull:false,menu:null};
    miners.set(connection,state);
    connection.once('end',()=>miners.delete(connection));
    connection.write('login',{...game.loginPacket,entityId:connection.id,gameMode:0,previousGameMode:-1,maxPlayers:4,viewDistance:3,simulationDistance:3});
    connection.write('position',{x:.5,y:64,z:.5,yaw:0,pitch:0,flags:0,teleportId:1});
    const chunk = new Chunk();
    for (let x=0;x<16;x++) for (let z=0;z<16;z++) {
      chunk.setBlockStateId(new Vec3(x,63,z),stoneState);
    }
    chunk.setBlockStateId(minePosition,miningBlock);
    connection.write('map_chunk',{x:0,z:0,heightmaps:{type:'compound',name:'',value:{}},chunkData:chunk.dump(),
      blockEntities:[], ...chunk.dumpLight()});
    connection.on('held_item_slot',packet=>{state.selected=packet.slotId;mining.selected.push(state.selected);});
    for (const type of ['look','position_look']) {
      connection.on(type,({yaw,pitch})=>actionPackets.look.push({bot:actor,yaw,pitch}));
    }
    for (const type of ['position','position_look']) {
      connection.on(type,({x,y,z,onGround})=>actionPackets.position.push({bot:actor,x,y,z,onGround}));
    }
    connection.on('entity_action',({actionId})=>{
      const start = actionId===0 || actionId==='start_sneaking';
      if (start || actionId===1 || actionId==='stop_sneaking') {
        actionPackets.sneak.push({bot:actor,active:start,at:Date.now()});
      }
      const sprint = actionId===3 || actionId==='start_sprinting';
      if (sprint || actionId===4 || actionId==='stop_sprinting') actionPackets.sprint.push({bot:actor,active:sprint});
    });
    connection.on('arm_animation',()=>mining.swings.push(Date.now()));
    connection.on('block_dig',({status,location,sequence}) => {
      if (status === 5) signs.releases.push(actor);
      if (status === 6 && state.customInventory) {
        inventoryPackets.swaps.push({bot:actor,slot:36+state.selected});
        if (state.ignoreSwap) return;
        const main = 36+state.selected;
        const slots = state.customInventory;
        [slots[main],slots[45]] = [slots[45],slots[main]];
        sendInventory(connection);
        return;
      }
      mining.packets.push({bot:actor,status,x:location.x,y:location.y,z:location.z});
      if (status === 0) shop.trace.push({bot:actor,action:'mine'});
      connection.write('acknowledge_player_digging',{sequenceId:sequence});
      if (status !== 2 || location.x !== minePosition.x || location.y !== minePosition.y ||
          location.z !== minePosition.z || !miningBlock || state.selected !== 1 || state.durability <= 0) return;
      if (state.rejectDig) {
        connection.write('block_change',{location:minePosition,type:miningBlock});
        return;
      }
      const original = miningBlock;
      mining.broken++;
      block(connection,0);
      updateTool(state.durability-1,connection);
      state.loot = Math.min(64,state.loot+1);
      sendInventory(connection);
      setTimeout(()=>{if (miners.size && !miningBlock) block(connection,original);},150);
    });
    connection.on('block_place',({location,hand,direction})=>{
      const {x,y,z} = location;
      signs.clicks.push({x,y,z,hand,direction});
      const slot = 36+state.selected;
      const stack = state.customInventory?.[slot];
      if (stack?.present && game.items[stack.itemId].name==='dirt' && offsets[direction]) {
        const destination = new Vec3(x,y,z).offset(...offsets[direction]);
        placements.push({actor,destination});
        if (state.rejectPlace) return;
        connection.write('block_change',{location:destination,type:game.blocksByName.dirt.defaultState});
        if (state.noStockUpdate) return;
        state.customInventory[slot] = stack.itemCount===1 ? empty : {...stack,itemCount:stack.itemCount-1};
        sendInventory(connection);
        return;
      }
      const target = signTargets.get([x,y,z].join(','));
      if (target && !connection.ended) setTimeout(()=>{
        if (!connection.ended) connection.write('open_sign_entity',{location,isFrontText:target==='Front'});
      },120);
    });
    connection.on('use_entity',packet=>{if(packet.mouse===1) inventoryPackets.hits.push(packet.target);});
    connection.on('use_item',({hand})=>{
      signs.uses.push(hand);
      const slot=36+state.selected;
      const food=state.customInventory?.[slot];
      if (!state.feeding || !food?.present || game.items[food.itemId]?.name!=='apple') return;
      setTimeout(()=>{
        if (connection.ended || !state.feeding || state.customInventory[slot]!==food) return;
        state.customInventory[slot]=food.itemCount>1 ? {...food,itemCount:food.itemCount-1} : empty;
        inventoryPackets.meals.push({slot});
        connection.write('update_health',{health:20,food:20,foodSaturation:5});
        connection.write('entity_status',{entityId:connection.id,entityStatus:9});
        sendInventory(connection);
      },180);
    });
    connection.on('update_sign',({location,isFrontText,text1,text2,text3,text4})=>{
      signs.writes.push({location,isFrontText,lines:[text1,text2,text3,text4]});
    });
    if (primary) {
      health(20);
      connection.on('client_command', packet => {
        if ((packet.actionId === 0 || packet.actionId === 'perform_respawn') && hp === 0) {
          setTimeout(()=>{ if (client === connection) health(20); },350);
        }
      });
    } else connection.write('update_health',{health:20,food:20,foodSaturation:5});
    inventory(false,connection);
    connection.on('window_click', packet => {
      if (packet.windowId===0 && packet.mode===2 && state.customInventory) {
        const {slot,mode,mouseButton}=packet;
        const slots=state.customInventory;
        inventoryPackets.moves.push({slot,mode,mouseButton});
        if (slot>=9 && slot<36 && mouseButton>=0 && mouseButton<9 && !state.cursor?.present) {
          [slots[slot],slots[36+mouseButton]]=[slots[36+mouseButton],slots[slot]];
        }
        sendInventory(connection);
        return;
      }
      if (packet.windowId===0 && [0,1].includes(packet.mode) && state.customInventory) {
        const {slot,mode,mouseButton}=packet;
        const slots=state.customInventory;
        const original=slots[slot];
        const cursor=state.cursor ?? empty;
        inventoryPackets.moves.push({slot,mode,mouseButton});
        if (mode===1) {
          const candidates=slot<36 ? [36,37,38,39,40,41,42,43,44] : Array.from({length:27},(_,i)=>i+9);
          const dest=candidates.find(index=>!slots[index].present);
          if (dest!==undefined && original.present) {
            slots[dest]=original;
            slots[slot]=empty;
          }
        } else if (mouseButton===1 && cursor.present && !original.present) {
          slots[slot]={...cursor,itemCount:1};
          state.cursor=cursor.itemCount>1 ? {...cursor,itemCount:cursor.itemCount-1} : empty;
        } else {
          slots[slot]=cursor;
          state.cursor=original;
        }
        sendInventory(connection);
        return;
      }
      if (packet.windowId===0 && packet.mode===4 && state.customInventory) {
        const item=state.customInventory[packet.slot];
        if (!item?.present) return;
        const count=packet.mouseButton===1 ? item.itemCount : 1;
        inventoryPackets.drops.push({bot:actor,slot:packet.slot,item:game.items[item.itemId].name,count});
        if (state.ignoreDrop) {
          sendInventory(connection);
          return;
        }
        const remaining=item.itemCount-count;
        state.customInventory[packet.slot]=remaining ? {...item,itemCount:remaining} : empty;
        if (state.afterDrop) {
          const action=state.afterDrop;
          state.afterDrop=null;
          action(state);
        }
        sendInventory(connection);
        return;
      }
      const {menu} = state;
      shop.clicks.push({id:packet.windowId,slot:packet.slot,button:packet.mouseButton,mode:packet.mode});
      if (!menu || packet.windowId !== menu.id || packet.slot !== 22 || packet.mouseButton !== 0 || packet.mode !== 0 ||
          menu.sold || ['wrong-item','wrong-title','no-confirm'].includes(menu.variant)) return;
      menu.sold = true;
      shop.sales.push({bot:actor,count:state.loot});
      shop.trace.push({bot:actor,action:'sell'});
      inventory(false,connection);
      if (menu.variant === 'server-close') {
        connection.write('close_window',{windowId:menu.id});
        state.menu = null;
      } else {
        connection.write('system_chat',{content:JSON.stringify({text:'Fixture shop: loot terjual.'}),isActionBar:false});
      }
    });
    connection.on('close_window', packet => {
      shop.closes.push(packet.windowId);
      if (packet.windowId === state.menu?.id) {
        state.menu = null;
        shop.trace.push({bot:actor,action:'close'});
      }
    });
    connection.on('chat_command', ({command}) => {
      commands.push('/'+command);
      if (command === 'shop' || command.startsWith('shop ')) {
        const variant = command.split(' ')[1];
        if (variant !== 'silent') setTimeout(()=>openShop(connection,variant),200);
        return;
      }
      const reply = command === 'sell all' ? 'Fixture lokal: loot terjual.' : 'Fixture lokal menerima /'+command;
      connection.write('system_chat',{content:JSON.stringify({text:reply}),isActionBar:false});
      if (command === 'sell all') inventory(false,connection);
    });
    connection.on('chat_message', ({message}) => {
      commands.push(message);
      connection.write('system_chat',{content:JSON.stringify({text:'Fixture lokal menerima: '+message}),isActionBar:false});
    });
  });

  if (!fixture.socketServer.listening) await once(fixture,'listening');
  instance.server.port = fixture.socketServer.address().port;
  async function connect(target = instance) {
    target.server.port = instance.server.port;
    const bot = mineflayer.createBot({host,port:target.server.port,version,username:target.cfg.username,auth:'offline',physicsEnabled,respawn:true});
    if (target === instance) minecraft = bot;
    const session = new (require('../src/session').Session)(target);
    session.bot=bot;
    session.automation.emergency=0;
    target.session = session;
    bot.on('messagestr', text => target.chat(text));
    bot.on('end', () => { session.dead = true; session.fisher?.wake(); target.state = 'stopped'; });
    await once(bot,'spawn');
    session.booted = true;
    target.setState('survival');
  }
  await connect();
  if (partner) await connect(partner);
  events.fill = () => inventory(true);
  events.worn = () => updateTool(5);
  events.fresh = () => updateTool(maxDurability);
  events.hard = () => block(client,game.blocksByName.obsidian.defaultState);
  events.stone = () => block(client,stoneState);
  events.time = (ticks = 0) => client.write('update_time',{age:BigInt(ticks),time:BigInt(ticks)});
  events.placeSign = ({x,y,z,side},present=true) => {
    const key = [x,y,z].join(',');
    if (present) signTargets.set(key,side);
    else signTargets.delete(key);
    client.write('block_change',{location:new Vec3(x,y,z),type:present?game.blocksByName.oak_sign.defaultState:0});
  };
  events.openSign = ({x,y,z,side})=>client.write('open_sign_entity',{
    location:new Vec3(x,y,z),isFrontText:side==='Front',
  });
  const fixtureItem = ([name,count,nbtData]) => ({present:true,itemId:game.itemsByName[name].id,itemCount:count,nbtData});
  events.stock = slots => {
    const state=miners.get(client);
    state.customInventory=Array.from({length:46},(_,slot)=>slots[slot]?fixtureItem(slots[slot]):empty);
    sendInventory(client);
  };
  events.rejectDig = value=>{miners.get(client).rejectDig=value;};
  events.rejectPlace = value=>{miners.get(client).rejectPlace=value;};
  events.noStockUpdate = value=>{miners.get(client).noStockUpdate=value;};
  events.ignoreSwap = value=>{miners.get(client).ignoreSwap=value;};
  events.feeding = (food,enabled=true)=>{
    miners.get(client).feeding=enabled;
    client.write('update_health',{health:20,food,foodSaturation:0});
  };
  events.ignoreDrop = value=>{miners.get(client).ignoreDrop=value;};
  events.replaceAfterDrop = (slot,item)=>{miners.get(client).afterDrop=state=>{state.customInventory[slot]=fixtureItem(item);};};
  events.clickWall = present=>client.write('block_change',{
    location:new Vec3(1,65,1),type:present?stoneState:0,
  });
  events.changeBlock = (location,name)=>client.write('block_change',{
    location,type:game.blocksByName[name].defaultState,
  });
  events.multiBlocks = (changes)=>client.write('multi_block_change',{
    chunkCoordinates:{x:0,y:4,z:0},
    records:changes.map(([x,y,z,name])=>(game.blocksByName[name].defaultState<<12)|(x<<8)|(z<<4)|(y-64)),
  });
  events.unloadBlocks = ()=>client.write('unload_chunk',{chunkX:0,chunkZ:0});
  let teleportId = 1;
  events.teleport = (x,y=64,z=.5,flags=0) => client.write('position',{
    x,y,z,yaw:0,pitch:0,flags,teleportId:++teleportId,
  });
  events.changeDimension = (world,x,finish = true) => {
    const key = 'minecraft:'+world;
    client.write('respawn',{dimension:key,worldName:key,hashedSeed:0n,gamemode:0,
      previousGamemode:0,isDebug:false,isFlat:false,copyMetadata:true,portalCooldown:0});
    if (finish) {
      events.teleport(x);
      health(20);
    }
  };
  events.finishDimension = x => {
    health(20);
    events.teleport(x);
  };
  events.empty = () => inventory(false);
  events.loot = (count = 3, slot = 9) => {
    const state = miners.get(client);
    state.loot = count;
    state.lootSlot = slot;
    sendInventory(client);
  };
  events.shop = variant => openShop(client,variant);
  events.closeshop = () => {
    const state = miners.get(client);
    if (!state.menu) return;
    client.write('close_window',{windowId:state.menu.id});
    state.menu = null;
    sendInventory(client);
  };
  events.damage = () => health(hp > 2 ? hp-2 : 18);
  events.death = () => health(0);
  events.player = join;
  let nearbyEntityId = 301;
  events.bobber = own=>events.spawnEntity('fishing_bobber',1,.5,own?client.id:client.id+10);
  events.bite = entityId=>client.write('entity_velocity',{entityId,velocity:{x:0,y:-2500,z:0}});
  events.spawnEntity = (type,x,z,objectData=0) => {
    const id = nearbyEntityId++;
    client.write('spawn_entity',{entityId:id,objectUUID:randomUUID(),type:game.entitiesByName[type].id,
      x,y:64,z,yaw:0,pitch:0,headPitch:0,objectData,velocity:{x:0,y:0,z:0}});
    return id;
  };
  events.moveEntity = (id,x,z) => client.write('entity_teleport',{entityId:id,x,y:64,z,yaw:0,pitch:0,onGround:true});
  events.removeEntity = id => client.write('entity_destroy',{entityIds:[id]});
  events.wall = present => client.write('block_change',{
    location:new Vec3(2,65,0),type:present?stoneState:0,
  });
  events.nearby = (x = 2) => {
    join();
    const playerId = nearbyEntityId++;
    const mobId = nearbyEntityId++;
    for (const connection of miners.keys()) {
      connection.write('named_entity_spawn',{entityId:playerId,playerUUID:visitor.uuid,x,y:64,z:2,yaw:0,pitch:0});
      connection.write('spawn_entity',{entityId:mobId,objectUUID:randomUUID(),type:game.entitiesByName.zombie.id,
        x:3,y:64,z:2,yaw:0,pitch:0,headPitch:0,objectData:0,velocity:{x:0,y:0,z:0}});
    }
    return visitor.name;
  };
  events.chat = chat;
  events.rejoin = async () => {
    const disconnected = once(minecraft,'end');
    minecraft.quit();
    await disconnected;
    await connect();
  };

  const {lobbyMacro,automation} = require('../src/members').createMembers({
    cfg:{members:{enabled:false,accounts:[owner]}},manager,saveConfig(){},
  });
  const dashboard = startWeb({macroFile:file,
    cfg:{dashboard:{host,port:0,password:randomBytes(24).toString('hex')}},
    manager,hub,store,
    members:{lobbyMacro,automation,settings:{enabled:true,publicUrl:'http://'+httpAuthority+':'+port,accounts:[owner],maxBots:localBots.length,maxPerMember:localBots.length},
      account:id=>id===owner.id?owner:undefined,
      owns:(actor,bot)=>actor.id===owner.id && localBots.includes(bot),
      setOnlinePlayers(){},redeem:async value=>value===token?owner:undefined,
      list:actor=>actor.id===owner.id?localBots:[]}});
  await once(dashboard,'listening');
  const worker = 'http://'+host+':'+dashboard.address().port;
  const workerFetch = (url,opts) => fetch(worker+url,opts);
  async function login() {
    const res = await workerFetch('/api/member-login',{method:'POST',headers:{'x-requested-with':'dash','content-type':'application/json'},
      body:JSON.stringify({token})});
    if (!res.ok) throw Error('Login fixture gagal.');
    return res.headers.get('set-cookie');
  }
  async function memberAPI(cookie, body) {
    const res = await workerFetch('/api/member/macros',{method:body?'POST':'GET',headers:{cookie,'content-type':'application/json','x-requested-with':'dash'},
      body:body?JSON.stringify(body):undefined});
    return {status:res.status,...await res.json()};
  }
  const cookie = (await login()).split(';')[0];
  const api = body => memberAPI(cookie,body);
  const existing = await api();
  if (!existing.macros.some(macro=>macro.id==='sell-local')) {
    const result = await api({action:'save',id:'sell-local',macro:{
      id:'sell-local',name:'Sell when full',auto:false, assignment:{mode:'explicit',bots:[botName]},
      trigger:{id:'full',type:'Inventory full',config:{capacity:'No empty slot',cooldown:5,fireAlreadyFull:true}},
      stops:[],steps:[{id:'delay',type:'Wait',config:{seconds:2}},{id:'sell',type:'Chat',config:{text:'/sell all'}}],
    }});
    if (result.status !== 200) throw Error(result.error);
  }

  const shopSteps = [
    {id:'shop',type:'Chat',config:{text:'/shop'}},
    {id:'shop-wait',type:'Wait for',config:{check:'Window opens',title:'Shop',windowType:'generic_9x3',timeout:5,onTimeout:'Fail'}},
    {id:'sell',type:'Use GUI',config:{title:'Shop',windowType:'generic_9x3',item:'emerald',slot:22,click:'Left click',result:'Fixture shop: loot terjual.',timeout:5}},
    {id:'close',type:'Close GUI',config:{title:'Shop',windowType:'generic_9x3'}},
  ];
  if (!existing.macros.some(macro=>macro.id==='shop-local')) {
    const result = await api({action:'save',id:'shop-local',macro:{
      id:'shop-local',name:'Sell via Shop',auto:false,assignment:{mode:'explicit',bots:[botName]},
      trigger:{id:'full',type:'Inventory full',config:{capacity:'No empty slot',cooldown:5,fireAlreadyFull:true}},
      stops:[],steps:shopSteps,
    }});
    if (result.status !== 200) throw Error(result.error);
  }

  if (!existing.macros.some(macro=>macro.id==='mining-local')) {
    const result = await api({action:'save',id:'mining-local',macro:{
      id:'mining-local',name:'Mine local stone',auto:false,assignment:{mode:'explicit',bots:[botName]},
      trigger:{id:'join',type:'Player joins',config:{player:'Visitor',cooldown:3}},
      stops:[{id:'tool',type:'Tool durability',config:{hand:'Main hand',item:'iron_pickaxe',remaining:4}}],
      steps:[
        {id:'equip',type:'Hold item',config:{item:'iron_pickaxe',hand:'Main hand'}},
        {id:'hold',type:'Hold left click',config:{target:'0 64 2',maxHold:8}},
        {id:'wait',type:'Wait',config:{seconds:5}},
        {id:'release',type:'Release left click',config:{}},
      ],
    }});
    if (result.status !== 200) throw Error(result.error);
  }

  if (partner) {
    const turns = {
      id:'mining-turns',name:'Mine in turns',auto:false,assignment:{mode:'explicit',bots:localBots.map(bot=>bot.name)},
      trigger:{id:'join',type:'Player joins',config:{player:'Visitor',cooldown:3}},
      stops:[{id:'tool',type:'Tool durability',config:{hand:'Main hand',item:'iron_pickaxe',remaining:4}}],
      steps:[{id:'lock',type:'One at a time',config:{task:'local-quarry',timeout:30},body:[
        {id:'targets',type:'For each',config:{collection:'Input lines',lines:'0 64 2',binding:'target',limit:10},body:[
          {id:'rounds',type:'Repeat',config:{repeatMode:'Fixed count',count:2,limit:8},body:[
            {id:'equip',type:'Hold item',config:{item:'iron_pickaxe',hand:'Main hand'}},
            {id:'dig',type:'Hold left click',config:{target:'{{target}}',maxHold:5}},
            {id:'wait',type:'Wait',config:{seconds:2}},
            {id:'release',type:'Release left click',config:{}},
            {id:'rest',type:'Wait',config:{seconds:1}},
          ]},
        ]},
      ]}],
    };
    const combined = structuredClone(turns);
    combined.id = 'mining-shop-turns';
    combined.name = 'Mine and Sell in turns';
    combined.steps[0].body.push(...shopSteps);
    for (const macro of [turns,combined]) {
      if (existing.macros.some(saved=>saved.id===macro.id)) continue;
      const result = await api({action:'save',id:macro.id,macro});
      if (result.status !== 200) throw Error(result.error);
    }
  }

  // Only the loopback lab proxy serves fixture controls. All macro calls use the regular member API.
  const controls = `(() => {
    const section = document.createElement('aside');
    section.style.cssText = 'position:fixed;bottom:12px;right:12px;z-index:30;max-width:min(300px,90vw);padding:9px 12px;background:#142332;color:#dbeafb;border:1px solid #456076;border-radius:12px;font:13px system-ui';
    const details = document.createElement('details');
    const summary = document.createElement('summary'); summary.textContent = 'Minecraft lokal · kontrol fixture';
    details.append(summary);
    const status = document.createElement('output'); status.style.display='block'; status.setAttribute('aria-live','polite');
    for (const [event,label] of Object.entries({fill:'Isi inventory',empty:'Kosongkan',worn:'Alat hampir aus',fresh:'Alat baru',hard:'Blok obsidian',stone:'Blok batu',damage:'Damage',death:'Death + respawn',player:'Pemain join',nearby:'Pemain muncul dekat bot',chat:'Chat pemain',shop:'Buka Shop',closeshop:'Tutup Shop',rejoin:'Bot masuk ulang'})) {
      const button = document.createElement('button'); button.type='button'; button.textContent=label;
      button.style.margin='4px';
      button.onclick=async()=>{button.disabled=true;try {
        const response=await fetch('/fixture/event/'+event,{method:'POST',headers:{'x-local-fixture':'1'}});
        status.textContent=(response.ok?'Dikirim: ':'Gagal: ')+label;
      } catch { status.textContent='Fixture tidak terhubung.'; } finally {button.disabled=false;}};
      details.append(button);
    }
    details.append(status); section.append(details); document.body.append(section);
  })();`;
  const gateway = createServer(async (req,res) => {
    try {
      if (req.url === '/' && req.method === 'GET') {
        res.writeHead(303,{'Set-Cookie':await login(),Location:localPath});
        return res.end();
      }
      if (req.url === '/fixture/controls.js') {
        res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8','Cache-Control':'no-store'});
        return res.end(controls);
      }
      const event = /^\/fixture\/event\/([a-z]+)$/.exec(req.url)?.[1];
      if (event) {
        if (req.method !== 'POST' || req.headers['x-local-fixture'] !== '1' ||
            (req.headers.origin && req.headers.origin !== 'http://'+req.headers.host) ||
            (await memberAPI(req.headers.cookie || '')).status !== 200 || !Object.hasOwn(events,event)) {
          res.writeHead(403); return res.end();
        }
        await events[event]();
        res.writeHead(204); return res.end();
      }
      const headers = {...req.headers};
      delete headers.host;
      delete headers.connection;
      const body = req.method==='GET'||req.method==='HEAD' ? undefined : req;
      const response = await workerFetch(req.url,{method:req.method,headers,body,...(body ? {duplex:'half'} : {}),redirect:'manual'});
      const outgoing = Object.fromEntries(response.headers);
      delete outgoing['content-length'];
      delete outgoing['content-encoding'];
      delete outgoing['transfer-encoding'];
      if (response.status === 303 && response.headers.get('location') === '/') {
        res.writeHead(303,{Location:'/'}); return res.end();
      }
      res.writeHead(response.status,outgoing);
      if (req.url.startsWith('/member?') && response.ok) {
        return res.end((await response.text()).replace('</html>','<script src="/fixture/controls.js"></script></html>'));
      }
      if (!response.body) return res.end();
      const stream = Readable.fromWeb(response.body);
      res.once('close', () => stream.destroy());
      stream.on('error', () => res.destroy());
      stream.pipe(res);
    } catch (error) {
      if (!res.headersSent) res.writeHead(500);
      res.end('Fixture lokal: '+error.message);
    }
  });
  await new Promise((resolve,reject)=>gateway.once('error',reject).listen(port,httpHost,resolve));
  const url = 'http://'+httpAuthority+':'+gateway.address().port+'/';
  return {url,api,events,commands,shop,mining,placements,actionPackets,signs,inventoryPackets,instance,partner,close() { gateway.close(); dashboard.close(); for (const bot of localBots) bot.session?.bot.quit(); fixture.close(); }};
}

if (require.main === module) {
  startLab().then(lab => {
    console.log('Dashboard member lokal: '+lab.url);
    const bots = [lab.instance, lab.partner].filter(Boolean);
    console.log('Bot: '+bots.map(bot => bot.name+' online').join(', ')+' | Minecraft: 127.0.0.1:'+lab.instance.server.port+' | SQLite: '+file);
    for (const event of ['SIGINT','SIGTERM']) process.once(event,()=>lab.close());
    if (process.argv.includes('--open')) {
      require('node:child_process').execFile('rundll32.exe',['url.dll,FileProtocolHandler',lab.url],{windowsHide:true},
        error=>{if(error) console.error('Buka alamat lokal di atas.');});
    }
  }).catch(error=>{ console.error(error.message); process.exit(1); });
}
module.exports = {startLab};
