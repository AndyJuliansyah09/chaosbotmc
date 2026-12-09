'use strict';
const protocol = require('minecraft-protocol');
const { Vec3 } = require('vec3');
const version = '1.20.1';
const Chunk = require('prismarine-chunk')(version);
const data = require('minecraft-data')(version);
const server = protocol.createServer({
  version, host: '127.0.0.1', port: 25565, motd: 'BOTMC local test',
  'max-players': 4, 'online-mode': false,
});
const state = (name) => data.blocksByName[name].defaultState;
const local = (x, z, y) => new Vec3(x & 15, y, z & 15);
const empty = {present:false};
const facing = [[0,-1,0],[0,1,0],[0,0,-1],[0,0,1],[-1,0,0],[1,0,0]];
const blocks = new Map();
const at = (x,z) => blocks.get((x >> 4) + ',' + (z >> 4));
for (let cx = -1; cx <= 0; cx++) {
  for (let cz = -1; cz <= 0; cz++) {
    const chunk = new Chunk();
    blocks.set(cx + ',' + cz, chunk);
    for (let x=0; x<16; x++) for (let z=0; z<16; z++) {
      const px = cx*16+x, pz = cz*16+z;
      chunk.setBlockStateId(new Vec3(x,63,z),state(Math.abs(px)<=1 && pz<=1 ? 'oak_planks' : 'grass_block'));
    }
  }
}
for (let x=-5; x<=5; x++) {
  const top = 65 + ((x+5) % 3);
  for (let y=64; y<=top; y++) at(x,-5).setBlockStateId(local(x,-5,y),state(x%2 ? 'stone_bricks' : 'oak_planks'));
}
at(0,-3).setBlockStateId(local(0,-3,65),state('dirt'));
at(-3,-3).setBlockStateId(local(-3,-3,64),state('sand'));
at(3,-3).setBlockStateId(local(3,-3,64),state('moss_block'));
server.on('listening', () => console.log('Minecraft test fixture ready at 127.0.0.1:25565'));
server.on('error', (error) => console.error(error));
server.on('playerJoin', (client) => {
  console.log('Connected:', client.username);
  client.write('login', {
    ...data.loginPacket, entityId: client.id, gameMode: 1, previousGameMode: -1,
    maxPlayers: 4, viewDistance: 3, simulationDistance: 3,
  });
  client.write('position', { x: .5, y: 64, z: .5, yaw: 180, pitch: 0, flags: 0, teleportId: 1 });
  for (const [key,chunk] of blocks) {
    const [x,z] = key.split(',').map(Number);
    client.write('map_chunk', {
      x,z,heightmaps:{type:'compound',name:'',value:{}},chunkData:chunk.dump(),
      blockEntities:[], ...chunk.dumpLight(),
    });
  }
  // A simulated nearby player for checking the viewer independently of a live server.
  const nearbyId = '9d1c9431-ec9d-4d0b-a22c-ee857b47acc1';
  client.write('player_info', {action:{add_player:true,update_listed:true},
    data:[{uuid:nearbyId,player:{name:'ViewerTest',properties:[]},listed:1}]});
  client.write('named_entity_spawn', {entityId:127,playerUUID:nearbyId,x:-1.5,y:64,z:-3.5,yaw:96,pitch:0});
  const items = Array.from({length:46},()=>empty);
  items[36]={present:true,itemId:data.itemsByName.oak_planks.id,itemCount:32,nbtData:undefined};
  items[37]={present:true,itemId:data.itemsByName.dirt.id,itemCount:16,nbtData:undefined};
  let selected = 0;
  let cursor = empty;
  let counter = 0;
  client.write('window_items',{windowId:0,stateId:counter,items,carriedItem:cursor});
  client.write('update_health',{health:20,food:20,foodSaturation:5});
  client.on('held_item_slot',({slotId})=>{selected=slotId;});
  client.on('window_click',({changedSlots,cursorItem})=>{
    for (const {location,item} of changedSlots) items[location]=item;
    cursor=cursorItem;
    client.write('window_items',{windowId:0,stateId:++counter,items,carriedItem:cursor});
  });
  const change = (p,type) => {
    at(p.x,p.z)?.setBlockStateId(local(p.x,p.z,p.y),type);
    client.write('block_change',{location:p,type});
  };
  client.on('block_dig', ({status,location,sequence}) => {
    if (status===0 || status===2) change(location,state('air'));
    client.write('acknowledge_player_digging',{sequenceId:sequence});
  });
  client.on('block_place', ({location,direction,sequence}) => {
    const [x,y,z] = facing[direction] || [0,0,0];
    const name = data.items[items[36+selected]?.itemId]?.name || 'oak_planks';
    if (data.blocksByName[name]) change({x:location.x+x,y:location.y+y,z:location.z+z},state(name));
    client.write('acknowledge_player_digging',{sequenceId:sequence});
  });
  client.on('chat_message', ({ message }) => {
    client.write('system_chat', { content: JSON.stringify({ text: message }), isActionBar: false });
  });
  client.on('error', (error) => console.error('Client error:', error.message));
});

