import fs from 'node:fs';
const [baselinePath,candidatePath]=process.argv.slice(2);
if(!baselinePath||!candidatePath)throw new Error('Usage: node scripts/compare-baileys-benchmarks.mjs baseline.json candidate.json');
const read=f=>JSON.parse(fs.readFileSync(f,'utf8'));
const a=read(baselinePath),b=read(candidatePath);
for(const field of ['node','platform','arch','cpu','logicalCpus','totalMemory','iterations','warmup','samples'])if(a[field]!==b[field])throw new Error('Incomparable workload/environment: '+field);
const median=values=>{const sorted=[...values].sort((a,b)=>a-b);return sorted[Math.floor(sorted.length/2)];};
const report={baseline:a.baileys,candidate:b.baileys,baselineCommit:a.commit,candidateCommit:b.commit,results:{}};
for(const [name,runs] of Object.entries(a.results)){
  const next=b.results[name];if(!Array.isArray(next)||next.length!==runs.length)throw new Error('Missing comparable samples: '+name);
  const oldMs=median(runs.map(x=>x.ms)),newMs=median(next.map(x=>x.ms));
  report.results[name]={baselineMedianMs:oldMs,candidateMedianMs:newMs,changePercent:(newMs/oldMs-1)*100,baselineMaxSampledRss:Math.max(...runs.map(x=>x.after.rss)),candidateMaxSampledRss:Math.max(...next.map(x=>x.after.rss))};
}
report.processPeakRssBytes={baseline:a.processPeakRssBytes??null,candidate:b.processPeakRssBytes??null};
console.log(JSON.stringify(report,null,2));
