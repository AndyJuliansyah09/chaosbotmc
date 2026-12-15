'use strict';
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');

function openOperations(file, cfg, configFile) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000');
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  db.exec(
    [
      'CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL)',
      'CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY,profile TEXT NOT NULL)',
      'CREATE TABLE IF NOT EXISTS identities(jid TEXT PRIMARY KEY,owner TEXT REFERENCES accounts ON DELETE CASCADE)',
      'CREATE TABLE IF NOT EXISTS subscriptions(owner TEXT REFERENCES accounts ON DELETE CASCADE,kind TEXT,player TEXT COLLATE NOCASE,PRIMARY KEY(owner,kind,player))',
      'CREATE TABLE IF NOT EXISTS presence(player TEXT COLLATE NOCASE PRIMARY KEY,state TEXT,since INTEGER,seen INTEGER)',
      'CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY,kind TEXT, player TEXT COLLATE NOCASE, ts INTEGER,detail TEXT)',
      'CREATE INDEX IF NOT EXISTS event_lookup ON events(player,ts)',
      'CREATE TABLE IF NOT EXISTS outbox(id INTEGER PRIMARY KEY,k TEXT,ts INTEGER,due INTEGER,attempts INTEGER DEFAULT 0,state TEXT,chat TEXT,body TEXT,extra TEXT,remote TEXT,error TEXT)',
      'CREATE INDEX IF NOT EXISTS delivery ON outbox(state,due)',
      'CREATE INDEX IF NOT EXISTS dedup ON outbox(k,ts)',
      'CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY,ts INTEGER,actor TEXT,action TEXT)',
      'CREATE TABLE IF NOT EXISTS targets(owner TEXT,player TEXT COLLATE NOCASE,PRIMARY KEY(owner,player))',
      'CREATE TABLE IF NOT EXISTS observations(id INTEGER PRIMARY KEY,uuid TEXT,player TEXT COLLATE NOCASE,world TEXT,bot TEXT,x INTEGER,y INTEGER,z INTEGER,ts INTEGER)',
      'CREATE INDEX IF NOT EXISTS obs_lookup ON observations(player,world,bot,ts)',
      'CREATE TABLE IF NOT EXISTS coverage(area TEXT PRIMARY KEY,cycle INTEGER,n INTEGER,bits BLOB,started INTEGER)',
      'CREATE TABLE IF NOT EXISTS cycles(area TEXT,cycle INTEGER,finished INTEGER,PRIMARY KEY(area,cycle))',
      'CREATE TABLE IF NOT EXISTS webhook_ids(id TEXT PRIMARY KEY,ts INTEGER)',
    ].join(';'),
  );
  const read = (key, fallback) =>
    JSON.parse(get('SELECT value FROM settings WHERE key=?', key)?.value ?? 'null') ?? fallback;
  const put = (key, value) => run('INSERT OR REPLACE INTO settings VALUES(?,?)', key, JSON.stringify(value));
  const audit = (actor, action) =>
    run('INSERT INTO audit(ts,actor,action) VALUES(?,?,?)', Date.now(), actor, action);
  const m = cfg.members;
  const deliveryGroup = () =>
    [m.deathGroup, cfg.notify?.whatsappChatId].find((id) => require('./members').GROUP.test(id));
  // The existing revision, tags and WA IDs are also used by the Rust session bridge.
  function persistMembers() {
    run('DELETE FROM accounts');
    for (const { deathPlayers = [], onlinePlayers = [], ...a } of m.accounts) {
      run('INSERT INTO accounts VALUES(?,?)', a.id, JSON.stringify(a));
      for (const id of new Set([a.id, ...(a.aliases || [])])) {
        if (get('SELECT 1 FROM identities WHERE jid=?', id))
          throw Error('Alias WhatsApp dipakai lebih dari satu akun.');
        run('INSERT INTO identities VALUES(?,?)', id, a.id);
      }
      for (const [kind, names] of Object.entries({ death: deathPlayers, online: onlinePlayers })) {
        for (const name of names)
          run('INSERT OR IGNORE INTO subscriptions VALUES(?,?,?)', a.id, kind, name.toLowerCase());
      }
    }
    put('group', { deathGroup: m.deathGroup, deathEnabled: m.deathEnabled });
  }
  if (!read('migrated')) {
    if (configFile) {
      const backup = file + '.pre-migration.json';
      if (!fs.existsSync(backup))
        fs.writeFileSync(backup, fs.readFileSync(configFile), { flag: 'wx', mode: 0o600 });
    }
    transaction(() => {
      persistMembers();
      put('migrated', 1);
    });
  } else {
    Object.assign(m, read('group'));
    m.accounts = all('SELECT * FROM accounts').map((row) => {
      const a = JSON.parse(row.profile);
      for (const kind of ['death', 'online'])
        a[kind + 'Players'] = all(
          'SELECT player FROM subscriptions WHERE kind=? AND owner=?',
          kind,
          row.id,
        ).map((s) => s.player);
      return a;
    });
  }
  for (const a of m.accounts)
    for (const k of ['deathPlayers', 'onlinePlayers'])
      if (a[k]) a[k] = [...new Set(a[k].map((n) => n.toLowerCase()))];

  function queue(k, chat, body, extra = {}, cooldown = 4000, ts = Date.now()) {
    if (!chat || get('SELECT 1 FROM outbox WHERE k=? AND ts>?', k, ts - cooldown)) return false;
    run(
      "INSERT INTO outbox(k,ts,due,state,chat,body,extra) VALUES(?,?,?,'pending',?,?,?)",
      k,
      ts,
      ts,
      chat,
      body.slice(0, 1800),
      JSON.stringify({ linkPreview: false, ...extra }),
    );
    return true;
  }
  let busy = false;
  async function flush(send, now = Date.now()) {
    if (busy) return;
    const row = get("SELECT * FROM outbox WHERE state='pending' AND due<=? ORDER BY id LIMIT 1", now);
    if (!row) return;
    const group = deliveryGroup();
    if (
      (group && row.chat !== group) ||
      (!group && row.chat.endsWith('@g.us')) ||
      (row.k.startsWith('death:') && cfg.members.deathEnabled === false)
    ) {
      run("UPDATE outbox SET state='cancelled',extra='{}' WHERE id=?", row.id);
      return;
    }
    busy = true;
    try {
      const extra = JSON.parse(row.extra);
      if (extra.mentions?.length) {
        const [kind, player] = row.k.split(':');
        const field = kind === 'death' ? 'deathPlayers' : 'onlinePlayers';
        extra.mentions = extra.mentions.filter((id) =>
          cfg.members.accounts.some((a) => a.id === id && a.enabled !== false && a[field]?.includes(player)),
        );
        if (!extra.mentions.length) {
          run("UPDATE outbox SET state='cancelled',extra='{}' WHERE id=?", row.id);
          return;
        }
        row.body =
          row.body.slice(0, row.body.lastIndexOf('\n')) +
          '\n' +
          extra.mentions.map((id) => '@' + id.split('@')[0]).join(' ');
      }
      let result;
      try {
        result = await send(row.chat, row.body, extra);
      } catch (error) {
        if (!extra.file || ![400, 404, 405, 413, 415, 422, 501].includes(error.status)) throw error;
        result = await send(row.chat, row.body, { linkPreview: false });
      }
      run(
        "UPDATE outbox SET state='accepted',remote=?,attempts=attempts+1,error=NULL,extra='{}' WHERE id=?",
        result?.id ? String(result.id) : null,
        row.id,
      );
    } catch (e) {
      const retry = row.attempts < 3 && ![400, 401, 403, 404].includes(e.status);
      run(
        'UPDATE outbox SET state=?,due=?,attempts=attempts+1,error=? WHERE id=?',
        retry ? 'pending' : 'failed',
        now + [5000, 30000, 120000, 0][row.attempts],
        e.status ? 'HTTP ' + e.status : 'Koneksi atau timeout WAHA',
        row.id,
      );
    } finally {
      busy = false;
    }
  }
  function clean(now = Date.now()) {
    for (const table of ['events', 'observations', 'outbox', 'audit', 'webhook_ids'])
      run('DELETE FROM ' + table + ' WHERE ts<?', now - (table === 'webhook_ids' ? 1 : 30) * 86400000);
    run('DELETE FROM presence WHERE seen<?', now - 30 * 86400000);
  }
  clean();
  return { db, run, get, all, read, put, transaction, persistMembers, queue, flush, audit, clean };
}
module.exports = { openOperations };
