'use strict';

const {mkdirSync, readFileSync, writeFileSync} = require('node:fs');
const {join} = require('node:path');

const root = join(__dirname, '..');
const publicRoot = join(root, 'public');
const output = join(root, 'dist', 'vercel');
const backend = URL.parse(process.env.BOTMC_API_ORIGIN ?? '');
if (!backend || backend.protocol !== 'https:' || backend.href !== backend.origin + '/' || backend.port) {
  throw Error('Set BOTMC_API_ORIGIN to the HTTPS origin of the BotMC VPS, e.g. https://api.example.com.');
}

const assets = [
  'utility.js','utility.css','glass.css', 'home.js', 'minecraft-chat.js', 'member-chat.js',
  'minimap.js', 'member-route.js', 'member-modules.js',
  'member-macros.js', 'member-macros.css', 'member-login.js',
  'gokil-icon.png', 'terrain-atlas.png', 'macro-icons.svg',
  'firefly-wide.jpg', 'firefly-mobile.jpg'
];
mkdirSync(join(output, 'assets'), {recursive: true});
for (const name of assets) {
  writeFileSync(join(output, 'assets', name), readFileSync(join(publicRoot, name)));
}

const endpoint = '<meta name="botmc-api-origin" content="' + backend.origin + '">';
const policy = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: " + backend.origin + ' https://minotar.net https://mc-heads.net https://textures.minecraft.net',
  "connect-src 'self' " + backend.origin,
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'"
].join('; ');
const security = '<meta http-equiv="Content-Security-Policy" content="' + policy + '">';
const page = name => readFileSync(join(publicRoot, name), 'utf8')
  .replace('<meta charset="utf-8">', '<meta charset="utf-8">\n  ' + endpoint + '\n  ' + security);
writeFileSync(join(output, 'member.html'), page('member.html').replace(/<!-- admin-only -->[\s\S]*?<!-- \/admin-only -->/g, ''));
const login = page('member-login.html');
writeFileSync(join(output, 'member-login.html'), login);
writeFileSync(join(output, 'bot-login.html'), login);

console.log('BotMC member frontend generated in dist/vercel for ' + backend.origin);
