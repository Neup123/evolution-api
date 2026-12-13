import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { test } from 'node:test';
import { patchNotificationParser, installNotificationParser } from '../scripts/patch-minio-notification-parser.mjs';
const require = createRequire(import.meta.url);
test('patched CSS parser resolves through both selector consumers and supports preview selectors', () => {
  for (const parent of ['css-select','cheerio-select']) {
    const req = createRequire(require.resolve(parent));
    assert.equal(req('css-what/package.json').version,'8.1.0');
  }
  const $ = require('cheerio').load('<html><head><title>Fixture</title><meta property="og:title" content="Meta"></head><body><a href="/path">a</a></body></html>');
  assert.equal($('title').text(),'Fixture');
  assert.equal($('meta[property="og:title"]').attr('content'),'Meta');
  assert.equal($('a[href]').length,1);
});
test('notification bridge is idempotent and rejects missing, duplicate or mixed anchors', () => {
  const variants = [
    ['cjs','var _Parser = require("stream-json/jsonl/Parser.js"); const asm = _Parser.make();','var _Parser = require("stream-json/jsonl/parser.js"); const asm = _Parser.default.asStream();'],
    ['esm',"import jsonLineParser from 'stream-json/jsonl/Parser.js'; const asm = jsonLineParser.make();","import jsonLineParser from 'stream-json/jsonl/parser.js'; const asm = jsonLineParser.asStream();"],
  ];
  for (const [variant,before,after] of variants) {
    assert.equal(patchNotificationParser(before,variant),after);
    assert.equal(patchNotificationParser(after,variant),after);
    assert.throws(()=>patchNotificationParser('unexpected',variant),/Unsupported/);
    assert.throws(()=>patchNotificationParser(before+before,variant),/Unsupported/);
    assert.throws(()=>patchNotificationParser(before+after,variant),/Unsupported/);
  }
  installNotificationParser();installNotificationParser();
});
for (const [name,mod] of [['cjs',require('minio')],['esm',await import('minio')]]) {
  test('actual MinIO '+name+' notification parser reads split JSONL and preserves own-property semantics',{timeout:15000},async()=>{
    const fixture=JSON.stringify({Records:[JSON.parse('{"eventName":"s3:ObjectCreated:Put","value":"synthetic","__proto__":{"fixture":true}}')]})+'\n';
    const server=createServer((_req,res)=>{
      res.writeHead(200,{'Content-Type':'application/json'});
      res.write(fixture.slice(0,20));res.write(fixture.slice(20));
    });
    server.listen(0,'127.0.0.1');await once(server,'listening');
    let poller;
    try {
      const client=new mod.Client({endPoint:'127.0.0.1',port:server.address().port,useSSL:false,accessKey:'fixture-only',secretKey:'fixture-only-secret',region:'us-east-1'});
      poller=client.listenBucketNotification('fixture-bucket','','',['s3:ObjectCreated:*']);
      const [event]=await once(poller,'notification',{signal:AbortSignal.timeout(5000)});
      assert.equal(event.eventName,'s3:ObjectCreated:Put');
      assert.equal(event.value,'synthetic');
      assert.equal(Object.getPrototypeOf(event),Object.prototype);
      assert.equal(Object.hasOwn(event,'__proto__'),true);
      assert.deepEqual(event.__proto__,{fixture:true});
    } finally {
      if(poller){poller.stop();poller.on('error',()=>{});}
      server.closeAllConnections();await new Promise(r=>server.close(r));
    }
  });
}
