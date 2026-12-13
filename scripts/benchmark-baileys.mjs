import {performance,monitorEventLoopDelay} from 'node:perf_hooks';
import {randomBytes,createHash} from 'node:crypto';
import {readFile,mkdtemp,writeFile,rm,rename} from 'node:fs/promises';
import {tmpdir,cpus,totalmem,platform,arch} from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';

const label=process.argv[2];
if(!label||!/^[a-zA-Z0-9._-]{1,60}$/.test(label))throw new Error('Usage: node --expose-gc scripts/benchmark-baileys.mjs BASELINE_OR_CANDIDATE');
const manifest=JSON.parse(await readFile('package.json','utf8'));
const installed=JSON.parse(await readFile('node_modules/baileys/package.json','utf8'));
if(manifest.dependencies.baileys!==installed.version)throw new Error('Installed package does not match exact pin');
const {Curve,aesEncrypt,aesDecrypt}=await import('baileys');
assert.equal(typeof Curve?.generateKeyPair,'function');
assert.equal(typeof aesEncrypt,'function');
const samples=5,warmup=200,iterations=1000;
const payload=Buffer.alloc(4096,42),key=randomBytes(32);
const peer=Curve.generateKeyPair();
const workloads={
  keypair_agreement:()=>{const pair=Curve.generateKeyPair();assert.equal(Curve.sharedKey(pair.private,peer.public).length,32);},
  sign_verify:()=>{const pair=Curve.generateKeyPair();const signature=Curve.sign(pair.private,payload);assert.equal(Curve.verify(pair.public,payload,signature),true);},
  aes_roundtrip:()=>assert.deepEqual(aesDecrypt(aesEncrypt(payload,key),key),payload),
};
const memory=()=>{global.gc?.();const m=process.memoryUsage();return {rss:m.rss,heapUsed:m.heapUsed,external:m.external,arrayBuffers:m.arrayBuffers};};
const output={label,baileys:installed.version,evolution:manifest.version,commit:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),node:process.version,platform:platform(),arch:arch(),cpu:cpus()[0]?.model,logicalCpus:cpus().length,totalMemory:totalmem(),lockSha256:createHash('sha256').update(await readFile('package-lock.json')).digest('hex'),warmup,iterations,samples,results:{}};
for(const [name,work] of Object.entries(workloads)){
  for(let i=0;i<warmup;i++)work();
  const runs=[];
  for(let s=0;s<samples;s++){
    const before=memory();const start=performance.now();
    for(let i=0;i<iterations;i++)work();
    const ms=performance.now()-start;runs.push({ms,opsPerSecond:iterations/ms*1000,before,after:memory()});
    await new Promise(resolve=>setImmediate(resolve));
  }
  output.results[name]=runs;
}
// Synthetic local file pre-key batch: no real auth state, no WhatsApp socket.
// This is filesystem/serialization pressure, not a measure of Redis/Prisma.
const dir=await mkdtemp(path.join(tmpdir(),'evo-bench-'));
try{
  const runs=[];
  for(let s=0;s<samples;s++){
    const before=memory();const start=performance.now();
    for(let base=0;base<812;base+=32){
      await Promise.all(Array.from({length:Math.min(32,812-base)},async(_,i)=>{
        const id=base+i;const filename=path.join(dir,String(id));
        await writeFile(filename+'.tmp',JSON.stringify({private:randomBytes(32).toString('base64'),public:randomBytes(32).toString('base64')}),{mode:0o600});
        await rename(filename+'.tmp',filename);
        assert.equal(Buffer.from(JSON.parse(await readFile(filename,'utf8')).private,'base64').length,32);
      }));
    }
    runs.push({ms:performance.now()-start,keys:812,before,after:memory()});
  }
  output.results.synthetic_file_prekeys=runs;
}finally{await rm(dir,{recursive:true,force:true});}
output.processPeakRssBytes=process.resourceUsage().maxRSS*1024;
output.limitations=['No network/socket construction','No actual Redis/Prisma writes','No real WhatsApp sessions','No end-to-end message throughput','Process RSS high-water mark is not allocator-specific peak'];
console.log(JSON.stringify(output,null,2));
