'use strict';
// Membaca item yang dipegang/dipakai pemain lain: nama custom, lore, CustomModelData, enchant.
// Item "custom" = punya lore ATAU CustomModelData (nama custom saja bisa dibuat siapa pun di anvil).
const WEAPON_RE = /(^|_)(sword|axe|bow|crossbow|trident|mace)$/;
const SLOTS = ['Tangan utama', 'Tangan kedua', 'Sepatu', 'Celana', 'Baju', 'Helm']; // equipment[0..5] (MC 1.9+)

function simplify(t) {
  if (!t || typeof t !== 'object') return t;
  switch (t.type) {
    case 'compound': {
      const o = {};
      for (const [k, v] of Object.entries(t.value || {})) o[k] = simplify(v);
      return o;
    }
    case 'list': {
      const l = t.value || {};
      const arr = l.value || [];
      return l.type === 'compound' ? arr.map((x) => simplify({ type: 'compound', value: x })) : arr;
    }
    default:
      return t.value !== undefined ? t.value : t;
  }
}

function chatText(v) {
  if (v == null) return '';
  if (typeof v === 'string') {
    const t = v.trim();
    if (t[0] === '{' || t[0] === '[') { try { return chatText(JSON.parse(t)); } catch (_) {} }
    return v;
  }
  if (Array.isArray(v)) return v.map(chatText).join('');
  if (typeof v === 'object') {
    return String(v.text != null ? chatText(v.text) : '') + (Array.isArray(v.extra) ? v.extra.map(chatText).join('') : '');
  }
  return String(v);
}
const clean = (s) => chatText(s).replace(/§./g, '').trim().slice(0, 80);

function itemInfo(item,{fullLore=false}={}) {
  if (!item || !item.name || item.name === 'air') return null;
  let title = '', lore = [], cmd = null, ench = [];
  const loreText = fullLore ? line=>chatText(line).replace(/§./g,'').trim() : clean;
  try {
    const nbt = item.nbt ? simplify(item.nbt) : null;
    if (nbt) {
      const d = nbt.display || {};
      title = clean(d.Name);
      lore = (Array.isArray(d.Lore) ? d.Lore : []).map(loreText).filter(Boolean);
      if (nbt.CustomModelData != null) cmd = Number(nbt.CustomModelData);
      const en = Array.isArray(nbt.Enchantments) ? nbt.Enchantments : [];
      ench = en.map((e) => String(e.id || '').replace('minecraft:', '') + (e.lvl ? ' ' + e.lvl : '')).slice(0, 6);
    }
    if (Array.isArray(item.components)) { // MC 1.20.5+ (best effort)
      const comp = {};
      for (const c of item.components) comp[String(c.type).replace(/^minecraft:/,'')] = simplify(c.data);
      if (comp.custom_name != null || comp.item_name != null) title = clean(comp.custom_name ?? comp.item_name);
      if (Array.isArray(comp.lore)) lore = comp.lore.map(line=>loreText(simplify(line))).filter(Boolean);
      const data = comp.custom_model_data ?? comp['minecraft:custom_model_data'];
      if (data != null) cmd = Number(data.floats?.[0] ?? data.value ?? data);
    }
  } catch (_) {}
  const base = item.displayName || item.name;
  return {
    name: item.name, base, title, lore: fullLore ? lore : lore.slice(0, 4), cmd: Number.isFinite(cmd) ? cmd : null, ench,
    custom: lore.length > 0 || (cmd != null && Number.isFinite(cmd)),
    weapon: WEAPON_RE.test(item.name), count: item.count || 1,
    label: title || base, key: [item.name, title, cmd, lore.join('/')].join('|'),
  };
}

function gearOf(entity) {
  const out = [];
  const eq = entity.equipment || [];
  for (let i = 0; i < Math.min(eq.length, 6); i++) {
    const info = itemInfo(eq[i]);
    if (info) out.push(Object.assign({ slot: SLOTS[i] || 'Slot ' + i }, info));
  }
  return out;
}

// Item yang di-pin di kartu pemain: senjata custom > item custom lain
function pinnedOf(gear) {
  return gear.find((g) => g.custom && g.weapon) || gear.find((g) => g.custom) || null;
}

module.exports = { itemInfo, gearOf, pinnedOf, simplify, clean, SLOTS };
