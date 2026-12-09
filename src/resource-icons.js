'use strict';

const { createHash } = require('node:crypto');
const dns = require('node:dns');
const https = require('node:https');
const { inflateRawSync } = require('node:zlib');
const { createItemModel } = require('./resource-models');

const MAX_PACK = 32 * 1024 * 1024;
const MAX_ENTRY = 128 * 1024;
const downloads = new Map();
const resourcePath = /^[a-z0-9_-]+(?::[a-z0-9_./-]+)?$|^[a-z0-9_./-]+$/;

function isPublicIPv4(address) {
  const [a, b] = address.split('.').map(Number);
  return a > 0 && a < 224 && ![10, 127].includes(a) &&
    !(a === 169 && b === 254) && !(a === 172 && b >= 16 && b <= 31) &&
    !(a === 192 && [0, 168].includes(b)) && !(a === 100 && b >= 64 && b <= 127) &&
    !(a === 198 && [18, 19].includes(b));
}

function download(url) {
  return new Promise((resolve, reject) => {
    const request = https.get(url, {
      family: 4, autoSelectFamily: false, signal: AbortSignal.timeout(15000),
      lookup(host, _options, callback) {
        dns.lookup(host, { family: 4 }, (error, address) => {
          if (error || !isPublicIPv4(address)) return callback(error || Error('Alamat resource pack ditolak.'));
          callback(null, address, 4);
        });
      },
    }, response => {
      if (response.statusCode !== 200 || Number(response.headers['content-length']) > MAX_PACK) {
        response.destroy();
        reject(Error('Resource pack tidak tersedia atau terlalu besar.'));
        return;
      }
      const chunks = [];
      let size = 0;
      response.on('error', reject);
      response.on('data', chunk => {
        size += chunk.length;
        if (size > MAX_PACK) response.destroy(Error('Resource pack terlalu besar.'));
        else chunks.push(chunk);
      });
      response.on('end', () => resolve(Buffer.concat(chunks)));
    });
    request.on('error', reject);
  });
}

function indexZip(buffer) {
  const directory = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (directory < 0 || directory + 22 > buffer.length) throw Error('ZIP tidak valid.');
  const count = buffer.readUInt16LE(directory + 10);
  let offset = buffer.readUInt32LE(directory + 16);
  const entries = new Map();
  for (let i = 0; i < count; i++) {
    if (offset + 46 > directory || buffer.readUInt32LE(offset) !== 0x02014b50) throw Error('Direktori ZIP tidak valid.');
    const nameSize = buffer.readUInt16LE(offset + 28);
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameSize);
    const size = buffer.readUInt32LE(offset + 24);
    const compressed = buffer.readUInt32LE(offset + 20);
    const method = buffer.readUInt16LE(offset + 10);
    const local = buffer.readUInt32LE(offset + 42);
    if (/^assets\/[a-z0-9_-]+\/(?:items|models|textures)\/[a-z0-9_./-]+\.(?:json|png)$/.test(name) &&
        size <= MAX_ENTRY && local + 30 < directory && (method === 0 || method === 8) &&
        buffer.readUInt32LE(local) === 0x04034b50) {
      const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
      if (start + compressed <= directory) entries.set(name, { start, compressed, size, method });
    }
    offset += 46 + nameSize + buffer.readUInt16LE(offset + 30) + buffer.readUInt16LE(offset + 32);
  }
  return (name) => {
    const entry = entries.get(name);
    if (!entry) return null;
    const bytes = buffer.subarray(entry.start, entry.start + entry.compressed);
    const raw = entry.method === 8 ? inflateRawSync(bytes, { maxOutputLength: MAX_ENTRY }) : bytes;
    return raw.length === entry.size ? raw : null;
  };
}

function resourceLocation(value, folder, extension) {
  if (typeof value !== 'string' || !resourcePath.test(value) || value.includes('..')) return null;
  const [domain, file] = value.includes(':') ? value.split(':') : ['minecraft', value];
  return 'assets/' + domain + '/' + folder + '/' + file + '.' + extension;
}

function pickModern(model, cmd, depth = 0) {
  if (!model || depth > 8) return null;
  const type = String(model.type).replace(/^minecraft:/, '');
  if (type === 'model') return model.model;
  if (type === 'range_dispatch' && /^(?:minecraft:)?custom_model_data$/.test(model.property)) {
    const value = cmd * (model.scale ?? 1);
    const applicable = Array.isArray(model.entries) ? model.entries.filter(entry => entry.threshold <= value) : [];
    const chosen = applicable.reduce((best, entry) => !best || entry.threshold >= best.threshold ? entry : best, null);
    return pickModern(chosen?.model || model.fallback, cmd, depth + 1);
  }
  if (type === 'composite' && Array.isArray(model.models)) {
    for (const child of model.models) {
      const result = pickModern(child, cmd, depth + 1);
      if (result) return result;
    }
  }
  return null;
}

function iconResolver(read) {
  const cache = new Map();
  const json = (path) => JSON.parse(read(path)?.toString('utf8') || 'null');
  const pngUrl = (png) => png?.length >= 24 && png.length <= MAX_ENTRY &&
    png.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) &&
    png.readUInt32BE(16) <= 1024 && png.readUInt32BE(20) <= 1024
    ? 'data:image/png;base64,' + png.toString('base64') : null;

  function resolve({ name, cmd }) {
    const key = name + ':' + cmd;
    if (cache.has(key)) return cache.get(key);
    let result = { icon: null, model: null };
    try {
      const modelId = 'item/' + name;
      const base = json(resourceLocation(modelId, 'models', 'json'));
      const modern = json(resourceLocation(name, 'items', 'json'));
      const overrides = Array.isArray(base?.overrides) && base.overrides.slice().reverse().find(entry =>
        Object.keys(entry.predicate || {}).length === 1 && Number.isFinite(entry.predicate.custom_model_data) &&
        cmd != null && entry.predicate.custom_model_data <= cmd);
      let id = pickModern(modern?.model, cmd) || overrides?.model || modelId;
      const textures = {};
      const display = {};
      let elements;
      for (let i = 0; id && i < 8; i++) {
        const model = json(resourceLocation(id, 'models', 'json'));
        Object.assign(textures, { ...model?.textures, ...textures });
        Object.assign(display, { ...model?.display, ...display });
        elements ??= model?.elements;
        id = model?.parent;
      }
      const textureUrl = (reference) => {
        for (let i = 0; typeof reference === 'string' && reference.startsWith('#') && i < 8; i++) {
          reference = Object.hasOwn(textures, reference.slice(1)) ? textures[reference.slice(1)] : null;
        }
        return pngUrl(read(resourceLocation(reference, 'textures', 'png')));
      };
      result = {
        icon: textureUrl(textures.layer0 || textures.particle) || pngUrl(read(resourceLocation(modelId, 'textures', 'png'))),
        model: Array.isArray(elements) ? createItemModel(elements, display, textureUrl) : null,
      };
    } catch { /* Fall back to vanilla when the pack entry cannot be decoded. */ }
    if (cache.size >= 96) cache.delete(cache.keys().next().value);
    cache.set(key, result);
    return result;
  }
  return resolve;
}

function loadPack(value, hash) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || /^\d+(?:\.\d+){3}$/.test(url.hostname) ||
      !/^[a-z0-9.-]+$/i.test(url.hostname)) throw Error('Resource pack perlu URL HTTPS publik.');
  const checksum = typeof hash === 'string' && /^[a-f0-9]{40}$/i.test(hash) ? hash.toLowerCase() : '';
  const key = checksum || url.href;
  if (!downloads.has(key)) {
    if (downloads.size >= 4) downloads.delete(downloads.keys().next().value);
    downloads.set(key, download(url).then(buffer => {
      if (checksum && createHash('sha1').update(buffer).digest('hex') !== checksum) throw Error('Hash resource pack berbeda.');
      return iconResolver(indexZip(buffer));
    }).catch(error => { downloads.delete(key); throw error; }));
  }
  return downloads.get(key);
}

function attachResourceIcons(bot, session) {
  const packs = new Map();
  function customResource(item, property) {
    for (const resolver of [...packs.values()].reverse()) {
      const result = resolver?.(item)[property];
      if (result) return result;
    }
    return null;
  }
  session.customIcon = item => customResource(item, 'icon');
  session.customModel = item => customResource(item, 'model');
  function load(data) {
    const key = data.uuid || 'legacy';
    const token = Symbol();
    pending.set(key, token);
    if (!packs.has(key) && packs.size >= 4) {
      const oldest = packs.keys().next().value;
      packs.delete(oldest);
      pending.delete(oldest);
    }
    packs.set(key, null);
    Promise.resolve().then(() => loadPack(data.url, data.hash)).then(resolver => {
      if (!session.dead && pending.get(key) === token) {
        packs.set(key, resolver);
        session.log('Resource pack viewer siap.');
        bot.emit('viewerResourcePack');
      }
    }).catch(() => {
      if (pending.get(key) === token) {
        packs.delete(key);
        if (!session.dead) session.log('Resource pack viewer tidak dapat dimuat.');
      }
    }).finally(() => {
      if (pending.get(key) === token) pending.delete(key);
    });
  }
  const pending = new Map();
  bot._client.on('add_resource_pack', load);
  bot._client.on('resource_pack_send', load);
  bot._client.on('remove_resource_pack', ({ uuid }) => {
    if (uuid) { packs.delete(uuid); pending.delete(uuid); }
    else { packs.clear(); pending.clear(); }
    bot.emit('viewerResourcePack');
  });
}

module.exports = { attachResourceIcons };
