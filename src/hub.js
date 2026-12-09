'use strict';
// Event bus pusat: manager/monitor -> web dashboard.
const { EventEmitter } = require('events');
const hub = new EventEmitter();
hub.setMaxListeners(100);
hub.clients = 0; // jumlah browser yang sedang membuka dashboard (diisi web.js)
module.exports = hub;
