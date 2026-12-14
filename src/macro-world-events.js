'use strict';

const worldEventTypes = ['World change','Teleported','Night / day'];
const dimension = value => String(value ?? '').trim().toLowerCase().replace(/^minecraft:/,'');

function validFilter(value) {
  return value == null || (typeof value === 'string' && value.length <= 128 &&
    (!value.trim() || /^(?:[a-z0-9_.-]+:)?[a-z0-9_/.-]+$/i.test(value.trim())));
}

function validateWorldEvent(type,config) {
  if (type === 'World change' && (!validFilter(config.from) || !validFilter(config.to))) {
    throw Error('World change · periksa ID dimensi asal dan tujuan.');
  }
  if (type === 'Teleported' && (!Number.isFinite(config.distance) || config.distance < 1 ||
      config.distance > 60_000_000 || !validFilter(config.world))) {
    throw Error('Teleported · periksa dimensi dan jarak minimum 1–60000000 blok.');
  }
  if (type === 'Night / day' && !['Day','Night'].includes(config.period)) {
    throw Error('Night / day · pilih Day atau Night.');
  }
}

function matchesDimension(wanted,actual) {
  return !wanted?.trim() || dimension(wanted) === dimension(actual);
}

function matchesWorldEvent(type,config,payload) {
  if (type === 'World change') {
    return matchesDimension(config.from,payload.from) && matchesDimension(config.to,payload.to);
  }
  if (type === 'Teleported') return payload.distance >= config.distance && matchesDimension(config.world,payload.world);
  return payload.period === config.period;
}

module.exports = {worldEventTypes,dimension,validateWorldEvent,matchesWorldEvent};
