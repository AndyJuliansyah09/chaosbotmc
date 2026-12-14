'use strict';

const {setTimeout:sleep} = require('node:timers/promises');
const {performance} = require('node:perf_hooks');
const {Vec3} = require('vec3');
const isCoordinate = value => Number.isInteger(value) && Math.abs(value) <= 30_000_000;
const isPosition = position => position && [position.x,position.y,position.z].every(isCoordinate);
const signBlock = block => /(?:^|_)sign$/.test(block?.name ?? '');
const lineKeys = ['line1','line2','line3','line4'];

function validateSign(config,writing = false) {
  if (!isPosition(config) || !['Front','Back'].includes(config.side)) {
    throw Error('Papan tanda · isi koordinat blok bulat dan pilih Front atau Back.');
  }
  if (writing && lineKeys.some(key=>config[key] != null &&
      (typeof config[key] !== 'string' || config[key].length > 45 || /[\x00-\x1f\x7f]/.test(config[key])))) {
    throw Error('Write on sign · tiap baris maksimal 45 karakter tanpa karakter kontrol.');
  }
}

function matchesSign(config,sign) {
  return !!sign && config.x === sign.position.x && config.y === sign.position.y &&
    config.z === sign.position.z && config.side === sign.side;
}

function usableBlock(client,position) {
  if (client.currentWindow || !client.entity?.position ||
      client.entity.position.distanceTo(position.offset(.5,.5,.5)) > 5) return null;
  const block = client.blockAt(position);
  return signBlock(block) ? block : null;
}

function createSignTracker(client) {
  let current;
  function clear() { current = undefined; }
  function read() {
    if (current && (performance.now() >= current.expires ||
        usableBlock(client,current.position)?.stateId !== current.stateId)) clear();
    return current;
  }
  function open(packet) {
    clear();
    if (!isPosition(packet.location) || (packet.isFrontText != null && typeof packet.isFrontText !== 'boolean')) return;
    const position = new Vec3(packet.location.x,packet.location.y,packet.location.z);
    const block = usableBlock(client,position);
    if (!block) return;
    current = {position,side:packet.isFrontText === false ? 'Back' : 'Front',stateId:block.stateId,
      expires:performance.now()+15000};
    return current;
  }
  function blockChanged(oldBlock,newBlock) {
    const position = newBlock?.position ?? oldBlock?.position;
    if (current && position?.equals(current.position) && newBlock?.stateId !== current.stateId) clear();
  }
  return {open,read,clear,blockChanged};
}

async function writeSign(client,tracker,config,expected,signal,check,beforeAction) {
  const deadline = performance.now()+3000;
  let sign;
  while (true) {
    check();
    sign = tracker.read();
    if (expected && sign !== expected) throw Error('Write on sign · editor pemicu sudah berganti atau ditutup.');
    if (sign) break;
    if (performance.now() >= deadline) throw Error('Write on sign · timeout menunggu editor papan tanda.');
    await sleep(30,null,{signal});
  }
  if (!matchesSign(config,sign)) throw Error('Write on sign · koordinat atau sisi editor tidak cocok.');
  const block = usableBlock(client,sign.position);
  if (!block) throw Error('Write on sign · papan tanda tidak dapat dijangkau.');
  beforeAction();
  // Consume the editor even if sending fails. Never repeat a potentially successful write.
  tracker.clear();
  client.updateSign(block,lineKeys.map(key=>config[key] ?? '').join('\n'),sign.side==='Back');
}

module.exports = {validateSign,matchesSign,createSignTracker,writeSign};
