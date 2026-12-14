'use strict';

const {performance} = require('node:perf_hooks');

function validateStill(config) {
  if (!Number.isFinite(config.epsilon) || config.epsilon < 0 || config.epsilon > 4 ||
      !Number.isFinite(config.seconds) || config.seconds < 1 || config.seconds > 30) {
    throw Error('Gerakan bot · isi toleransi 0–4 blok dan durasi 1–30 detik.');
  }
}

function createMotionHistory() {
  const history = [];
  function record(position) {
    if (!position || ![position.x,position.y,position.z].every(Number.isFinite)) return;
    const now = performance.now();
    while (history.length > 1 && (history[1].time < now-30000 || history.length >= 1024)) history.shift();
    if (!history.length || history.at(-1).position.distanceTo(position) !== 0) {
      history.push({time:now,position:position.clone()});
    }
  }
  function still(config) {
    const cutoff = performance.now()-config.seconds*1000;
    if (!history.length) return null;
    const current = history.at(-1).position;
    for (let index=history.length-1;index>=0;index--) {
      const sample = history[index];
      if (sample.position.distanceTo(current)>config.epsilon) return false;
      if (sample.time<=cutoff) return true;
    }
    return null;
  }
  return {record,still,reset() { history.length=0; }};
}

module.exports = {validateStill,createMotionHistory};
