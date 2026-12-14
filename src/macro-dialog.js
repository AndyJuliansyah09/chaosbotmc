'use strict';

const nbt = require('prismarine-nbt');
const {formatMinecraftChat} = require('./minecraft-chat');

const resource = /^(?:[a-z0-9_.-]+:)?[a-z0-9_/.-]+$/i;
const normalize = value => value.trim().toLowerCase();
const resourceKey = value => {
  const key = normalize(value);
  return key.includes(':') ? key : 'minecraft:'+key;
};

function validateDialog(config) {
  for (const key of ['dialogKind','dialogId','title']) {
    const value = config[key];
    if (value != null && (typeof value !== 'string' || value.length>160 ||
        (key!=='title' && value.trim() && !resource.test(value.trim())))) {
      throw Error('Dialog · periksa filter jenis, ID, dan judul.');
    }
  }
}

function matchesDialog(config,dialog) {
  return !!dialog && (!config.dialogKind?.trim() || resourceKey(config.dialogKind)===dialog.kind) &&
    (!config.dialogId?.trim() || resourceKey(config.dialogId)===dialog.id) &&
    (!config.title?.trim() || normalize(config.title)===normalize(dialog.title));
}

function metadata(tag,client,id) {
  const type = tag?.value?.type;
  const title = tag?.value?.title;
  const kind = type?.type==='string' && resource.test(type.value) && type.value.length<=160
    ? resourceKey(type.value) : '';
  let text = '';
  try {
    if (title) text = formatMinecraftChat(nbt.simplify(title),client.registry?.language).text.slice(0,160);
  } catch {}
  return {kind,id,title:text};
}

// Installed before login because Minecraft sends registry entries during configuration.
function installMacroDialog(client) {
  const protocol = client._client;
  let registered = [];
  let current;
  function clear() { current = undefined; }
  client.macroDialog = {read:()=>current,clear};
  protocol.on('registry_data',packet=>{
    if (packet.id!=='minecraft:dialog') return;
    registered = (packet.entries ?? []).slice(0,4096).map(({key,value})=>
      metadata(value,client,typeof key==='string' && key.length<=160 && resource.test(key) ? resourceKey(key) : ''));
    clear();
  });
  protocol.on('show_dialog',({dialog})=>{
    clear();
    if (protocol.state!=='play' || !dialog) return;
    const entry = Number.isInteger(dialog.dialog) ? registered[dialog.dialog] : undefined;
    current = dialog.data ? metadata(dialog.data,client,'') : {...entry,kind:entry?.kind ?? '',title:entry?.title ?? ''};
    client.emit('macroDialogOpen',current);
  });
  protocol.on('clear_dialog',clear);
  protocol.on('start_configuration',()=>{ registered = []; clear(); });
  for (const event of ['windowOpen','signOpen','death','respawn','end']) client.on(event,clear);
}

module.exports = {installMacroDialog,validateDialog,matchesDialog};
