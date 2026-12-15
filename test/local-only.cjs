'use strict';
const net = require('node:net');
const connect = net.Socket.prototype.connect;
const local = (host) => ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host);
net.Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = typeof first === 'object' ? first.host : args[1];
  if (host && typeof host === 'string' && !local(host)) throw Error('Pengujian hanya di loopback');
  return connect.apply(this, args);
};
const request = global.fetch;
global.fetch = function (url, ...args) {
  if (!local(new URL(url.url || url).hostname)) throw Error('HTTP nonlokal dilarang');
  return request(url, ...args);
};
