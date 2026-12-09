'use strict';
const http = require('node:http');
const crypto = require('node:crypto');
const path = require('node:path');
const member = '62000000000@c.us';
const hmacKey = crypto.randomBytes(32).toString('hex');
const memberKey = '01'.repeat(32);
process.env.BOT_CONFIG = path.join(__dirname,'config.local.json');
process.env.BOTMC_WAHA_HMAC_KEY = hmacKey;
process.env.BOTMC_MEMBER_KEY = memberKey;

const mock = http.createServer(async (req,res)=>{
  if (req.method === 'GET' && ['/member-preview', '/bot-preview'].includes(req.url)) {
    const body = JSON.stringify({event:'message',session:'default',payload:{
      from:member,fromMe:false,id:crypto.randomUUID(),body:req.url === '/bot-preview' ? 'b!webme' : 'b!web',
    }});
    latestMessage = undefined;
    try {
      const response = await fetch('http://127.0.0.1:3007/hooks/waha', {
        method:'POST',headers:{'x-webhook-hmac':crypto.createHmac('sha512',hmacKey).update(body).digest('hex')},
        body,signal:AbortSignal.timeout(3000),
      });
      if (!response.ok || !latestMessage) throw new Error('No DM produced. Try again shortly.');
      res.writeHead(303,{location:latestMessage}); return res.end();
    } catch (e) { res.writeHead(503); return res.end(e.message); }
  }
  if (req.method === 'POST' && req.url === '/api/sendText') {
    const chunks=[];
    for await (const chunk of req) chunks.push(chunk);
    const data=JSON.parse(Buffer.concat(chunks));
    const link=typeof data.text==='string' && /https:\/\/127\.0\.0\.1:3007\/(?:member-login|bot-login)#[\w-]{43}/.exec(data.text);
    if (data.chatId===member && link) latestMessage=link[0].replace('https:','http:');
    res.writeHead(201); return res.end('{}');
  }
  res.writeHead(404); res.end();
});
let latestMessage;
mock.listen(3010,'127.0.0.1',()=>console.log('Preview member: http://127.0.0.1:3010/member-preview'));
require('./minecraft-fixture.cjs');
require('./index.js');

