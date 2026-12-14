'use strict';

const appearanceTypes = new Set(['Player appears','Mob appears']);
const departureTypes = new Set(['Player leaves','Mob leaves']);
const nearbyTypes = new Set([...appearanceTypes,...departureTypes]);
const mobTypes = new Set(['mob','animal','hostile','passive','water_creature','ambient','water_ambient','underground_water_creature','axolotls']);
const mobCategories = new Set(['Hostile mobs','Passive mobs','Neutral mobs','Ambient mobs','Water mobs','Utility mobs','Boss mobs','NPCs']);
const normalize = value => value.trim().toLowerCase().replace(/^minecraft:/,'');
const validRadius = radius => Number.isFinite(radius) && radius >= 1 && radius <= 128;
const validFilter = value => typeof value === 'string' && value.length <= 64;

function isPlayerEvent(type) {
  return type === 'Player appears' || type === 'Player leaves';
}

function validateNearby(type,config) {
  const filter = isPlayerEvent(type) ? config.player : config.entity;
  if (!validRadius(config.radius ?? 16) || (filter != null && !validFilter(filter))) {
    throw Error(type+' · periksa nama dan radius 1–128 blok.');
  }
}

function matchesNearby(client,entity,type,config) {
  if (!isNearby(client,entity,config.radius ?? 16)) return false;
  if (isPlayerEvent(type)) {
    return entity.type === 'player' && !!entity.username &&
      entity.username.toLowerCase().includes((config.player ?? '').trim().toLowerCase());
  }
  return (mobTypes.has(entity.type) || mobCategories.has(entity.kind)) &&
    (!(config.entity ?? '').trim() || normalize(entity.name ?? '') === normalize(config.entity));
}

function isNearby(client,entity,radius) {
  return entity && entity !== client.entity && entity.isValid !== false && entity.position &&
    client.entity?.position?.distanceTo(entity.position) <= radius;
}

function matchesEntity(entity,filter) {
  return String(entity.id) === filter || normalize(entity.name ?? '') === filter ||
    normalize(entity.username ?? '') === filter;
}

function closestEntity(client,name,radius) {
  const filter = normalize(name);
  let closest;
  let distance = Infinity;
  for (const entity of Object.values(client.entities ?? {})) {
    if (!isNearby(client,entity,radius) || !matchesEntity(entity,filter)) continue;
    const current = client.entity.position.distanceTo(entity.position);
    if (current < distance || (current === distance && entity.id < closest.id)) {
      closest = entity;
      distance = current;
    }
  }
  return closest;
}

function visible(client,entity) {
  if (!client.world?.raycast) return false;
  const eye = client.entity.position.offset(0,client.entity.eyeHeight ?? 1.62,0);
  const target = entity.position.offset(0,(entity.height ?? 0)/2,0);
  if (!client.blockAt(target,false)) return false;
  const direction = target.minus(eye);
  const distance = direction.norm();
  return distance === 0 || !client.world.raycast(eye,direction.unit(),distance);
}

const entityChecks = new Map(['Entity in view','Entity is gone'].map(check=>[check,{
  valid: c => validFilter(c.entity) && !!c.entity.trim() && validRadius(c.radius) &&
    (check !== 'Entity in view' || ['Visible','Tracked'].includes(c.sight)),
  test: (c,client) => {
    if (!client.entity?.position || !client.entities) return false;
    const filter = normalize(c.entity);
    const found = Object.values(client.entities).some(entity =>
      isNearby(client,entity,c.radius) &&
      matchesEntity(entity,filter) &&
      (check !== 'Entity in view' || c.sight === 'Tracked' || visible(client,entity)));
    return check === 'Entity is gone' ? !found : found;
  },
}]));

module.exports = {appearanceTypes,departureTypes,nearbyTypes,validateNearby,matchesNearby,entityChecks,closestEntity};
