'use strict';
const { SocksClient } = require('socks');
function proxyConnector(session, server, key, open = SocksClient.createConnection.bind(SocksClient)) {
  if (typeof key !== 'string' || !/^[A-Z0-9_]{1,48}$/.test(key)) throw Error('ID proxy tidak valid.');
  const raw = process.env['BOTMC_PROXY_' + key];
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw Error('Konfigurasi proxy wajib belum tersedia.');
  }
  if (url.protocol !== 'socks5:' || !url.hostname || !url.port)
    throw Error('Proxy wajib SOCKS5 dengan port.');
  const proxy = {
    host: url.hostname,
    port: Number(url.port),
    type: 5,
    userId: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
  };
  return (client) => {
    if (session.dead) return;
    open({ command: 'connect', proxy, destination: { host: server.host, port: server.port }, timeout: 12000 })
      .then(({ socket }) => {
        if (session.dead) {
          socket.destroy();
          return;
        }
        client.setSocket(socket);
        client.emit('connect');
      })
      .catch(() => {
        if (!session.dead) session.inst.onSessionEnd(session, 'Koneksi SOCKS5 gagal', { slow: true });
      });
  };
}
module.exports = { proxyConnector };
