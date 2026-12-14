import {createHash} from 'node:crypto';
const image='https://ghcr.io/v2/neup123/evolution-api';
const tags=['v5.5.2','v5.6.0','sha-68608a7f0646f4a99f4ba84bbaea5e30a43effab','sha-68608a7','sha-8bbd49cff44b0e73285b3d00b7c9d6038575152c','sha-8bbd49c','sha-216174a'];
try{
 const tokenResponse=await fetch('https://ghcr.io/token?service=ghcr.io&scope=repository:neup123/evolution-api:pull',{signal:AbortSignal.timeout(10000)});
 if(!tokenResponse.ok)throw Error('token-status-'+tokenResponse.status);
 const token=(await tokenResponse.json()).token;
 if(!token)throw Error('no-anonymous-pull-token');
 const headers={Authorization:'Bearer '+token,Accept:'application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json'};
 async function manifest(ref){
   const r=await fetch(image+'/manifests/'+ref,{headers,signal:AbortSignal.timeout(10000)});
   if(!r.ok)return {status:r.status};
   const b=Buffer.from(await r.arrayBuffer()), digest='sha256:'+createHash('sha256').update(b).digest('hex');
   return {status:r.status,digest,verifiedHeader:r.headers.get('docker-content-digest')===digest,data:JSON.parse(b)};
 }
 for(const tag of tags){
   try{
   const m=await manifest(tag);
   if(m.status!==200){console.log('REGISTRY_TAG '+JSON.stringify({tag,status:m.status}));continue;}
   const target=m.data.manifests?.find(x=>x.platform?.os==='linux'&&x.platform?.architecture==='amd64');
   const p=target?await manifest(target.digest):m;
   if(p.status!==200||!p.data.config?.digest)throw Error('platform-manifest-missing');
   const r=await fetch(image+'/blobs/'+p.data.config.digest,{headers,signal:AbortSignal.timeout(10000)});
   if(!r.ok)throw Error('config-status-'+r.status);
   const b=Buffer.from(await r.arrayBuffer()), digest='sha256:'+createHash('sha256').update(b).digest('hex');
   if(digest!==p.data.config.digest)throw Error('config-digest-mismatch');
   const cfg=JSON.parse(b).config, labels=cfg.Labels||{};
   console.log('REGISTRY_TAG '+JSON.stringify({tag,status:200,digest:m.digest,verifiedHeader:m.verifiedHeader,platformDigest:p.digest,version:labels['org.opencontainers.image.version'],revision:labels['org.opencontainers.image.revision'],source:(cfg.Env||[]).find(x=>x.startsWith('SOURCE_REVISION='))?.split('=')[1]}));
   }catch(e){console.log('REGISTRY_ERROR '+JSON.stringify({tag,kind:e.name,message:String(e.message).slice(0,100)}))}
 }
 console.log('REGISTRY_PROBE_DONE');
}catch(e){console.log('REGISTRY_PROBE_FAILED '+e.name+' '+String(e.message).slice(0,100));process.exitCode=1;}
