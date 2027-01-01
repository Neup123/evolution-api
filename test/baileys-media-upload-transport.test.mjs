import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createServer as httpsServer } from 'node:https';
import { createServer as httpServer } from 'node:http';
import { connect } from 'node:net';
import { once } from 'node:events';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { ProxyAgent } from 'undici';

const require=createRequire(import.meta.url);
const root=dirname(require.resolve('baileys/package.json'));
assert.equal(require('baileys/package.json').version,'7.4.0');
const {getWAUploadToServer}=await import(pathToFileURL(join(root,'lib/Utils/messages-media.js')).href);
const logger={level:'silent',trace(){},debug(){},info(){},warn(detail,message){console.error('FIXTURE_UPLOAD_WARN',message,detail?.trace);},error(){},fatal(){},child(){return this;}};
async function listen(server){
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  return server.address().port;
}
test('installed Node upload uses the configured CONNECT proxy, retries an idle host and fails finitely when all hosts stall',{timeout:15000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'native-upload-'));
  const sockets=new Set();
  const servers=[];
  let nodeAgent,fetchAgent;
  try{
    const certPath=join(dir,'cert.pem'),keyPath=join(dir,'key.pem'),file=join(dir,'media.bin');
    execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1,DNS:localhost','-keyout',keyPath,'-out',certPath],{stdio:'ignore'});
    const cert=await readFile(certPath),key=await readFile(keyPath);
    const bytes=Buffer.from('synthetic media upload payload');
    await writeFile(file,bytes);
    const arrivals=[];
    function endpoint(name,stall){
      const server=httpsServer({cert,key},(req,res)=>{
        const chunks=[];
        req.on('data',x=>chunks.push(x));
        req.on('end',()=>{
          arrivals.push({name,bytes:Buffer.concat(chunks),length:req.headers['content-length']});
          if(!stall){
            res.writeHead(200,{'content-type':'application/json'});
            res.end(JSON.stringify({url:'https://fixture.invalid/media',direct_path:'/fixture'}));
          }
        });
      });
      server.on('connection',socket=>{sockets.add(socket);socket.once('close',()=>sockets.delete(socket));});
      servers.push(server);
      return server;
    }
    const stalled=await listen(endpoint('stall',true));
    const healthy=await listen(endpoint('healthy',false));
    const tunnels=[];
    const proxy=httpServer();
    proxy.on('connect',(req,client,head)=>{
      const target=new URL('http://'+req.url);
      if(target.hostname!=='127.0.0.1'||![stalled,healthy].includes(Number(target.port))){client.destroy();return;}
      tunnels.push(Number(target.port));
      const upstream=connect(Number(target.port),'127.0.0.1',()=>{
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if(head.length)upstream.write(head);
        upstream.pipe(client);client.pipe(upstream);
      });
      for(const s of [client,upstream]){sockets.add(s);s.on('error',()=>{});s.once('close',()=>sockets.delete(s));}
      client.once('close',()=>upstream.destroy());
      upstream.once('close',()=>client.destroy());
    });
    servers.push(proxy);
    const proxyPort=await listen(proxy);
    // Keep certificate verification enabled. Trust only the synthetic CA for
    // target TLS over the actual HttpsProxyAgent CONNECT tunnel.
    class FixtureProxyAgent extends HttpsProxyAgent{
      connect(req,opts){return super.connect(req,{...opts,ca:cert,servername:'localhost'});}
    }
    nodeAgent=new FixtureProxyAgent('http://127.0.0.1:'+proxyPort);
    fetchAgent=new ProxyAgent({uri:'http://127.0.0.1:'+proxyPort,requestTls:{ca:cert,servername:'localhost'}});
    const uploader=ports=>getWAUploadToServer({customUploadHosts:[],agent:nodeAgent,fetchAgent,logger,options:{}},
      async()=>({auth:'synthetic',hosts:ports.map(port=>({hostname:'127.0.0.1:'+port}))}));
    const args={mediaType:'image',fileEncSha256B64:Buffer.alloc(32,3).toString('base64'),timeoutMs:300};
    const result=await uploader([stalled,healthy])(file,args).catch(error=>{console.error('FIXTURE_PROXY_COUNTS',tunnels,arrivals.map(x=>x.name));throw error;});
    assert.equal(result.directPath,'/fixture');
    assert.deepEqual(tunnels,[stalled,healthy]);
    assert.deepEqual(arrivals.map(x=>x.name),['stall','healthy']);
    assert.ok(arrivals.every(x=>x.bytes.equals(bytes)&&Number(x.length)===bytes.length));
    await assert.rejects(uploader([stalled])(file,args),error=>error?.output?.statusCode===500);
    assert.deepEqual(tunnels,[stalled,healthy,stalled]);
    // The top-level Node proxy remains mandatory when a standalone caller
    // has no fetch dispatcher. Native 7.4 still otherwise drops this agent.
    const nodeOnly=getWAUploadToServer({customUploadHosts:[],agent:nodeAgent,logger,options:{}},
      async()=>({auth:'synthetic',hosts:[{hostname:'127.0.0.1:'+healthy}]}));
    assert.equal((await nodeOnly(file,args)).directPath,'/fixture');
    assert.deepEqual(tunnels,[stalled,healthy,stalled,healthy]);
    assert.ok(arrivals.at(-1).bytes.equals(bytes));
  }finally{
    nodeAgent?.destroy();
    await fetchAgent?.close();
    for(const socket of sockets)socket.destroy();
    await Promise.all(servers.map(server=>new Promise(resolve=>server.close(resolve))));
    await rm(dir,{recursive:true,force:true});
  }
});
