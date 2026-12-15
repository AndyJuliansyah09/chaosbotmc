'use strict';

const {performance} = require('node:perf_hooks');
const {itemName} = require('./macro-items');
const air = new Set(['air','cave_air','void_air']);
const serverBlockPackets = ['block_change','multi_block_change','explosion'];

function validateBlockBroken({block,radius=16}) {
  if (!Number.isFinite(radius) || radius<1 || radius>128 ||
      (block != null && (typeof block!=='string' || block.length>128 ||
        (block.trim() && !/^(?:[a-z0-9_.-]+:)?[a-z0-9_/.-]+$/i.test(block.trim()))))) {
    throw Error('Block broken · periksa Block ID dan radius 1–128 blok.');
  }
}

function matchesBlockBroken(config,blocks) {
  const filter = itemName(config.block);
  return blocks.some(block=>(!filter || filter===block.name) && block.distance<=(config.radius ?? 16));
}

function observeBlockBreaks(client,dispatch) {
  // Mineflayer can predict a dig result locally before the server changes the
  // block. Keep only a short, bounded record so the authoritative update can
  // confirm it, and never dispatch from the prediction itself.
  const predictions = new Map();
  let batch;
  function observe(oldBlock,newBlock) {
    if (!oldBlock?.position || !newBlock) return;
    const key = oldBlock.position.toString();
    const oldAir = air.has(oldBlock.name);
    const newAir = air.has(newBlock.name);
    if (!batch) {
      if (!newAir) predictions.delete(key);
      else if (!oldAir) {
        if (predictions.size>=128) predictions.delete(predictions.keys().next().value);
        predictions.set(key,{name:oldBlock.name,expires:performance.now()+2500});
      }
      return;
    }
    const prior = batch.get(key);
    const prediction = predictions.get(key);
    predictions.delete(key);
    const name = prior ? prior.name : oldAir ? (prediction?.expires>=performance.now() ? prediction.name : null) : oldBlock.name;
    batch.set(key,{name,position:oldBlock.position,newAir,current:newBlock.name});
  }
  function flush() {
    const changes = batch;
    batch = undefined;
    const position = client.entity?.position;
    if (!changes || !position) return;
    const blocks = [];
    for (const change of changes.values()) {
      client.emit('macroServerBlock',change.position,change.current);
      if (change.name && change.newAir) {
        blocks.push({name:change.name,distance:position.distanceTo(change.position.offset(.5,.5,.5))});
      }
    }
    if (blocks.length) dispatch(blocks);
  }
  return {begin() {batch=new Map();},observe,flush,clear() {predictions.clear();batch=undefined;}};
}

module.exports = {serverBlockPackets,validateBlockBroken,matchesBlockBroken,observeBlockBreaks};
