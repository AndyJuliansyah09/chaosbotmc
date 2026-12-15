'use strict';

const {matchesItem} = require('./macro-items');
const {matchesWindow,validateWindowFilters} = require('./macro-gui');
const {itemInfo} = require('./items');

// Variables are numeric operands. Their contents never become operators or code.
function calculate(expression,resolve) {
  const invalid=()=>Error('Calculation · periksa angka, {{variabel}}, operator dan tanda kurung.');
  if (typeof expression!=='string' || !expression.trim() || expression.length>512) throw invalid();
  const tokens=expression.match(/\{\{\s*[a-zA-Z_]\w{0,63}(?:\.[a-zA-Z_]\w{0,63})?\s*\}\}|\d+(?:\.\d+)?|[^\s]/g);
  let index=0;
  function operand(depth) {
    if (depth>20) throw invalid();
    const token=tokens[index++];
    if (token==='-' || token==='+') return (token==='-'?-1:1)*operand(depth+1);
    if (token==='(') {
      const value=sum(depth+1);
      if (tokens[index++]!==')') throw invalid();
      return value;
    }
    if (token?.startsWith('{{')) return resolve ? resolve(token) : 1;
    if (!/^\d+(?:\.\d+)?$/.test(token) || !Number.isFinite(Number(token))) throw invalid();
    return Number(token);
  }
  function product(depth) {
    let value=operand(depth);
    while (tokens[index]==='*' || tokens[index]==='/') {
      const op=tokens[index++];
      const right=operand(depth);
      if (resolve && op==='/' && right===0) throw Error('Calculation · pembagian dengan nol.');
      value=op==='*' ? value*right : value/right;
    }
    return value;
  }
  function sum(depth) {
    let value=product(depth);
    while (tokens[index]==='+' || tokens[index]==='-') {
      const op=tokens[index++];
      const right=product(depth);
      value=op==='+' ? value+right : value-right;
    }
    return value;
  }
  const result=sum(0);
  if (index!==tokens.length || (resolve && !Number.isFinite(result))) throw invalid();
  return result;
}

function validatePrice(config) {
  validateWindowFilters(config);
  if ((!config.title?.trim() && !config.windowType?.trim()) ||
      !Number.isInteger(config.slot) || config.slot<0 || config.slot>127 ||
      typeof config.item!=='string' || !/^(?:minecraft:)?[a-z0-9_]+$/i.test(config.item.trim()) ||
      !['id-ID','en-US'].includes(config.locale ?? 'id-ID')) {
    throw Error('GUI price · periksa menu, slot, ID item dan locale id-ID atau en-US.');
  }
}

function readPrice(window,config) {
  if (!matchesWindow(window,config) || !(config.slot<window.inventoryStart) ||
      !matchesItem(window.slots[config.slot],config)) throw Error('GUI price · menu atau item tidak cocok.');
  const info=itemInfo(window.slots[config.slot],{fullLore:true});
  const prices=info.lore.filter(line=>/^(?:harga|price)\b/i.test(line));
  const raw=prices.length===1 && /^(?:harga|price)\s*[:=]?\s*(?:rp\.?|\$)?\s*([0-9.,]+)$/i.exec(prices[0])?.[1];
  const english=config.locale==='en-US';
  const number=english ? /^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/ : /^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d+)?$/;
  if (!raw || !number.test(raw)) throw Error('GUI price · diperlukan satu baris Harga atau Price yang jelas.');
  const value=Number(english ? raw.replaceAll(',','') : raw.replaceAll('.','').replace(',','.'));
  if (!Number.isFinite(value) || value>Number.MAX_SAFE_INTEGER) throw Error('GUI price · angka di luar batas.');
  return value;
}

module.exports = {calculate,validatePrice,readPrice};
