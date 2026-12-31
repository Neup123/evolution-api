import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const words = {
  views: ['Campaign views','תצוגות קמפיין','Προβολές καμπάνιας'],
  manage: ['Manage campaigns','ניהול קמפיינים','Διαχείριση καμπανιών'],
  replies: ['Replies','תשובות','Απαντήσεις'],
  stats: ['Statistics','סטטיסטיקה','Στατιστικά'],
  planningNav: ['Planning preview','תצוגה מקדימה','Προεπισκόπηση προγραμματισμού'],
  retro: ['Find sent messages','איתור הודעות שנשלחו','Εύρεση απεσταλμένων'],
  campaign: ['Campaign','קמפיין','Καμπάνια'],
  viewReplies: ['View campaign replies','הצגת תשובות הקמפיין','Προβολή απαντήσεων καμπάνιας'],
  paused: ['Paused','מושהה','Σε παύση'],
  planning: ['Planning preview','תצוגה מקדימה של התכנון','Προεπισκόπηση προγραμματισμού'],
  previewCampaign: ['Preview campaign','קמפיין לתצוגה','Καμπάνια προεπισκόπησης'],
  previewReadOnly: ['Read-only snapshot. Assignments are not locked and may change before sending.','תמונת מצב לקריאה בלבד. השיוכים אינם נעולים ועשויים להשתנות לפני השליחה.','Στιγμιότυπο μόνο για ανάγνωση. Οι αναθέσεις μπορεί να αλλάξουν πριν από την αποστολή.'],
  variables: ['Variable sources','מקורות משתנים','Πηγές μεταβλητών'],
  statRegion: ['Campaign statistics','סטטיסטיקת קמפיין','Στατιστικά καμπάνιας'],
  statCampaign: ['Statistics campaign','קמפיין לסטטיסטיקה','Καμπάνια στατιστικών'],
  totals: ['Campaign totals','סיכום קמפיין','Σύνολα καμπάνιας'],
  recipients: ['Recipients','נמענים','Παραλήπτες'],
  sent: ['Sent','נשלחו','Στάλθηκαν'],
  replied: ['Replied','השיבו','Απάντησαν'],
  successful: ['Successful','הצלחות','Επιτυχίες'],
  byStatus: ['Outcomes by status','תוצאות לפי סטטוס','Αποτελέσματα ανά κατάσταση'],
  followStatus: ['Needs follow-up','דורש מעקב','Χρειάζεται παρακολούθηση'],
  successfulStatus: ['Successful','הצליח','Επιτυχής'],
  byNumber: ['By sending number','לפי מספר שולח','Ανά αριθμό αποστολής'],
  unassigned: ['Unassigned','לא משויך','Χωρίς ανάθεση'], unmarkedStatus: ['Unmarked','טרם סומן','Χωρίς σήμανση'],
  csv: ['Export CSV','ייצוא CSV','Εξαγωγή CSV'], json: ['Export JSON','ייצוא JSON','Εξαγωγή JSON'],
  search: ['Search phone or name','חיפוש שם או מספר טלפון','Αναζήτηση ονόματος ή τηλεφώνου'],
  filter: ['Only conversations with replies','רק שיחות שהתקבלה בהן תשובה','Μόνο συνομιλίες με απάντηση'],
  unread: ['Unread','לא נקראו','Μη αναγνωσμένα'],
  waiting: ['Waiting for reply','ממתין לתשובה','Αναμονή απάντησης'],
  status: ['Status','סטטוס','Κατάσταση'],
  back: ['Back','חזרה','Πίσω'],
  selected: ['Selected conversation','השיחה שנבחרה','Επιλεγμένη συνομιλία'],
  composer: ['Write a reply','כתיבת תשובה','Γράψτε απάντηση'],
  outcome: ['Outcome status','סטטוס טיפול','Κατάσταση αποτελέσματος'],
  outcomeNote: ['Outcome note','הערת תוצאה','Σημείωση αποτελέσματος'],
  markedBy: ['Marked by','סומן על ידי','Σημειώθηκε από'],
  saveOutcome: ['Save outcome','שמירה','Αποθήκευση αποτελέσματος'],
  marker: ['Campaign started','תחילת הקמפיין','Έναρξη καμπάνιας'],
  older: ['Load older messages','טעינת הודעות קודמות','Φόρτωση παλαιότερων μηνυμάτων'],
  quick: ['Quick replies','תשובות מהירות','Γρήγορες απαντήσεις'],
  newQuick: ['New quick reply','תשובה מהירה חדשה','Νέα γρήγορη απάντηση'],
  addQuick: ['Add quick reply','הוספת תשובה מהירה','Προσθήκη γρήγορης απάντησης'],
  removeQuick: ['Remove quick reply: ','הסרת תשובה מהירה: ','Αφαίρεση γρήγορης απάντησης: '],
  optOut: ['Opted out · Replies disabled','הוסר · התשובות מושבתות','Εξαιρέθηκε · Οι απαντήσεις απενεργοποιήθηκαν'],
  replyVariables: ['Insert a variable value','הוספת ערך משתנה','Εισαγωγή τιμής μεταβλητής'],
  variable: ['Variable','משתנה','Μεταβλητή'],
  valueToInsert: ['Value to insert','ערך להוספה','Τιμή προς εισαγωγή'],
  insertValue: ['Insert value','הוספת ערך','Εισαγωγή τιμής'],
  activity: ['Recipient wrote after the campaign send; source campaign not confirmed.','הנמען כתב לאחר שליחת הקמפיין; לא ניתן לשייך את התשובה לקמפיין מסוים.','Ο παραλήπτης έγραψε μετά την αποστολή· δεν έχει επιβεβαιωθεί σε ποια καμπάνια απάντησε.'],
  safety: ['Safety review','בדיקת בטיחות','Έλεγχος ασφάλειας'],
  openSafety: ['Review number holds and follow-ups','בדיקת השהיות מספרים והודעות המשך','Έλεγχος παύσεων αριθμών και συνεχειών'],
  reviewGroup: ['Confirm safety review','אישור בדיקת בטיחות','Επιβεβαίωση ελέγχου ασφάλειας'],
  releasePause: ['Review release pause','בדיקת שחרור השהיה','Έλεγχος άρσης παύσης'],
  keepPause: ['Review keep pause','בדיקת השארת השהיה','Έλεγχος διατήρησης παύσης'],
  releaseHold: ['Review release hold','בדיקת שחרור עיכוב','Έλεγχος άρσης αναμονής'],
  releaseGlobal: ['Review release','בדיקת שחרור','Έλεγχος άρσης'],
  reviewSkip: ['Review skip','בדיקת דילוג','Έλεγχος παράλειψης'],
  operator: ['Operator','שם הבודק','Χειριστής'],
  evidence: ['Evidence and reason','ראיות וסיבת ההחלטה','Στοιχεία και αιτιολογία'],
  confirm: ['Confirm action','אישור הפעולה','Επιβεβαίωση ενέργειας'],
  audit: ['View audit history','הצגת היסטוריית הבדיקה','Προβολή ιστορικού'],
  cancel: ['Cancel','ביטול','Ακύρωση'],
  recorded: ['Recorded: Kept','נרשם: נשאר','Καταγράφηκε: Διατηρήθηκε'],
  global: ['Unattributed sender: all numbers held','שולח לא מזוהה: כל המספרים מושהים','Μη ταυτοποιημένος αποστολέας: όλοι οι αριθμοί σε αναμονή'],
  retroCampaign: ['Campaign to match','קמפיין להתאמה','Καμπάνια για αντιστοίχιση'],
  previewMatches: ['Preview matches','תצוגת התאמות','Προεπισκόπηση αντιστοιχιών'],
  addSelected: ['Add selected as already sent','הוספת הנבחרים כהודעות שנשלחו','Προσθήκη επιλεγμένων ως ήδη σταλμένων'],
  selectPrefix: ['Select ','בחירת ','Επιλογή '],
  retroTable: ['Sent message matches table','טבלת התאמות הודעות שנשלחו','Πίνακας αντιστοίχισης απεσταλμένων'],
  messageId: ['Message ID','מזהה הודעה','Αναγνωριστικό μηνύματος'],
};
const locales = ['en','he','el'];
const widths = [360,768,1280];
const phones = {
  ada: '+12025550931', ben: '+12025550932', noReply: '+12025550933',
  activity: '+12025550934', stop: '+12025550935', pending: '+12025550936', retro: '+12025550937',
};
const jid = phone => phone.slice(1)+'@s.whatsapp.net';
const campaignName = 'Operator review fixture';
const followName = 'Operator follow-up fixture';
const templateText = 'Synthetic package campaign message with a friendly greeting.';
const customStatus = { id: 'fixture-confirmed',name:'Fixture Confirmed',color:'#16734b',countsAsSuccess:true };
const statuses = [
  { id:'successful',name:'Successful',color:'#15803d',countsAsSuccess:true },
  { id:'needs-follow-up',name:'Needs follow-up',color:'#b45309',countsAsSuccess:false },customStatus,
];
const eventTime = new Date(Date.now()-3600000);
const before = new Date(eventTime.getTime()-86400000);
const after = new Date(eventTime.getTime()+60000);

async function seed({base,apiKey,prisma,instances}) {
  assert.equal(new URL(base).hostname,'127.0.0.1');
  assert.equal(instances.length,2);
  const [a,b]=instances; assert.match(a.name,/^staging-campaign-operator-a$/); assert.match(b.name,/^staging-campaign-operator-b$/);
  for(const instance of instances) assert.equal((await prisma.instance.findUnique({where:{id:instance.id}})).connectionStatus,'close');
  const api=async(path,method='GET',body,status=200)=>{
    const response=await fetch(base+path,{method,headers:{apikey:apiKey,...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    assert.equal(response.status,status,method+' '+path+' returned '+response.status);
    return status===204?null:response.json();
  };
  const draft={name:campaignName,audience:{sources:['imported'],combine:'OR'},templates:{en:{text:templateText},he:{text:'הודעת בדיקה'},el:{text:'Δοκιμαστικό μήνυμα'}},variableDefaults:{fixture_name:'Guest'},fallbackLanguage:'en',participatingInstances:[a.id,b.id],defaultDailyCap:10,cooldownDays:0,routingRules:[],optOutKeywords:{},outcomeStatuses:statuses};
  const campaign=await api('/campaigns/create','POST',draft,201);
  const followup=await api('/campaigns/create','POST',{...draft,name:followName,followUpOfCampaignId:campaign.id},201);
  const campaignId=campaign.id,followId=followup.id;
  const recipients=[['ada','en'],['ben','he'],['noReply','el'],['activity','en'],['stop','el'],['pending','en']].map(([key,explicitLanguage])=>({phone:phones[key],explicitLanguage,timezone:'UTC',location:{latitude:37.98,longitude:23.72},variables:{fixture_name:'Synthetic '+key}}));
  await api('/campaigns/'+campaignId+'/recipients/import','POST',{recipients});
  await api('/campaigns/'+followId+'/recipients/import','POST',{recipients:[recipients[0]]});
  const templateIds=[];
  for(const [instance,allowed] of [[a,true],[b,false]]){
    const t=await prisma.settingsTemplate.create({data:{name:'Operator fixture '+instance.name,settings:{campaigns:{allowed,region:'+1',languages:['en','he','el'],dailyCap:10,warmup:{startedAt:before.toISOString(),dailyCaps:[5,10]},optOutPausePercent:25},automationSafety:{outreach:{enabled:true,newOrDormantRecipientsPerDay:12,dormantAfterDays:180}}}}});
    templateIds.push(t.id);
    await prisma.settingsTemplateBinding.create({data:{instanceId:instance.id,templateId:t.id,scope:'instance',target:''}});
  }
  const names={ada:'Fixture Ada',ben:'Fixture Ben',noReply:'Fixture No reply',activity:'Fixture Activity',stop:'Fixture Opted out'};
  for(const [key,name] of Object.entries(names)){
    const sender=key==='ben'?b:a;
    await prisma.contact.create({data:{instanceId:sender.id,remoteJid:jid(phones[key]),pushName:name}});
    await prisma.chat.create({data:{instanceId:sender.id,remoteJid:jid(phones[key]),name,unreadMessages:key==='ada'?2:0}});
  }
  const archiveAccounts=new Map();
  for(const i of [a,b]){
    const account=await prisma.archiveAccount.create({data:{id:randomUUID(),instanceName:i.name}});
    archiveAccounts.set(i.id,account.id);
  }
  const addArchive=async(instance,phone,providerId,text,date,fromMe)=>{
    const accountId=archiveAccounts.get(instance.id),id=randomUUID(),eventId=randomUUID();
    await prisma.archiveMessage.create({data:{id,accountId,waMessageId:providerId,chatJid:jid(phone),fromMe,messageType:'conversation',sentAt:date,firstEventId:eventId}});
    await prisma.archiveMessageRevision.create({data:{id:randomUUID(),accountId,archiveMessageId:id,eventId,revision:1,projection:{text},occurredAt:date}});
  };
  const sends=Object.fromEntries(['ada','ben','noReply','activity','stop'].map(k=>[k,randomUUID()]));
  const replies=[];
  for(const [key,instance,language] of [['ada',a,'en'],['ben',b,'he'],['noReply',a,'el'],['activity',a,'en'],['stop',a,'el']]){
    const send={id:randomUUID(),campaignId,phone:phones[key],instanceId:instance.id,language,state:'sent',messageId:sends[key],sentAt:eventTime.toISOString(),createdAt:eventTime.toISOString(),updatedAt:eventTime.toISOString()};
    await prisma.$executeRawUnsafe('INSERT INTO campaigns.sends(id,campaign_id,phone,payload) VALUES ($1,$2,$3,$4::jsonb)',send.id,campaignId,send.phone,JSON.stringify(send));
    await addArchive(instance,send.phone,send.messageId,templateText,eventTime,true);
    if(['ada','ben','activity','stop'].includes(key)){
      await prisma.recipientEngagement.create({data:{instanceId:instance.id,recipient:jid(send.phone),firstInboundAt:after,lastInboundAt:after}});
      if(key!=='activity'){
        const reply={id:randomUUID(),campaignId,phone:send.phone,instanceId:instance.id,messageId:randomUUID(),direction:'inbound',text:key==='ada'?'Fixture Ada replied once':key==='ben'?'Fixture Ben replied':'STOP',createdAt:after.toISOString()};
        replies.push(reply);
        await addArchive(instance,reply.phone,reply.messageId,reply.text,after,false);
        await prisma.$executeRawUnsafe('INSERT INTO campaigns.replies(campaign_id,instance_id,message_id,payload) VALUES ($1,$2,$3,$4::jsonb)',campaignId,reply.instanceId,reply.messageId,JSON.stringify(reply));
      }
    }
  }
  const benAnswer={id:randomUUID(),campaignId,phone:phones.ben,instanceId:b.id,messageId:randomUUID(),direction:'outbound',text:'Fixture Ben was answered',createdAt:new Date(after.getTime()+1000).toISOString()};
  await addArchive(b,benAnswer.phone,benAnswer.messageId,benAnswer.text,new Date(benAnswer.createdAt),true);
  await prisma.$executeRawUnsafe('INSERT INTO campaigns.replies(campaign_id,instance_id,message_id,payload) VALUES ($1,$2,$3,$4::jsonb)',campaignId,benAnswer.instanceId,benAnswer.messageId,JSON.stringify(benAnswer));
  for(let i=0;i<51;i++) await addArchive(a,phones.ada,randomUUID(),'Fixture earlier '+String(i).padStart(2,'0'),new Date(before.getTime()+i*1000),false);
  await api('/campaigns/'+campaignId+'/recipients/'+encodeURIComponent(phones.ben)+'/outcome','POST',{statusId:'successful',markedBy:'Fixture prior operator',note:'Previously confirmed'},201);
  const claim={claimId:randomUUID(),change:{id:randomUUID(),campaignId,phone:phones.activity,statusId:'needs-follow-up',markedBy:'system',markedAt:eventTime.toISOString()},instanceId:a.id,addLabelId:'synthetic-pending-only'};
  await prisma.$executeRawUnsafe("UPDATE campaigns.definitions SET payload=payload || $2::jsonb WHERE id=$1",campaignId,JSON.stringify({lifecycle:'paused',enrolledInstanceIds:[a.id],outcomeLabelClaims:{[phones.activity]:claim}}));
  await prisma.$executeRawUnsafe("UPDATE campaigns.definitions SET payload=payload || $2::jsonb WHERE id=$1",followId,JSON.stringify({lifecycle:'paused',enrolledInstanceIds:[a.id]}));
  await prisma.$executeRawUnsafe('INSERT INTO campaigns.suppressions(phone,payload) VALUES ($1,$2::jsonb)',phones.stop,JSON.stringify({phone:phones.stop,optedOutAt:after.toISOString(),sourceCampaignId:campaignId}));
  const pauseGeneration=randomUUID(),holdGeneration=randomUUID(),globalGeneration=randomUUID();
  await prisma.$executeRawUnsafe('INSERT INTO campaigns.sender_pauses(instance_id,threshold_percent,numerator,denominator,generation) VALUES ($1,25,1,4,$2)',a.id,pauseGeneration);
  await prisma.$executeRawUnsafe('INSERT INTO campaigns.unattributed_optout_holds(instance_id,generation,legacy_untracked) VALUES ($1,$2,true)',b.id,holdGeneration);
  assert.equal((await prisma.$queryRawUnsafe("SELECT instance_id FROM campaigns.unattributed_optout_holds WHERE instance_id=''")).length,0);
  await prisma.$executeRawUnsafe("INSERT INTO campaigns.unattributed_optout_holds(instance_id,generation,legacy_untracked) VALUES ('',$1,true)",globalGeneration);
  const retroProviderId='fixture-retro-'+randomUUID();
  const retroMessage=await prisma.message.create({data:{instanceId:a.id,key:{id:retroProviderId,remoteJid:jid(phones.retro),fromMe:true},remoteJid:jid(phones.retro),waMessageId:retroProviderId,messageType:'conversation',message:{conversation:templateText},messageTimestamp:Math.floor(eventTime.getTime()/1000),source:'web'}});
  const countSends=async()=>Number((await prisma.$queryRawUnsafe('SELECT count(*)::int AS n FROM campaigns.sends WHERE campaign_id=$1',campaignId))[0].n);
  const countWrites=async()=>{
    const [definition]=await prisma.$queryRawUnsafe("SELECT payload->'outcomeHistory' AS history,payload->'outcomeLabelClaims' AS claims FROM campaigns.definitions WHERE id=$1",campaignId);
    return {sends:await countSends(),outcomes:definition?.history?.length??0,labelClaims:Object.keys(definition?.claims??{}).length,operatorActions:Number((await prisma.$queryRawUnsafe('SELECT count(*)::int AS n FROM campaigns.sender_operator_actions WHERE instance_id IN ($1,$2) OR generation=$3',a.id,b.id,globalGeneration))[0].n),followupActions:Number((await prisma.$queryRawUnsafe('SELECT count(*)::int AS n FROM campaigns.follow_up_operator_actions WHERE campaign_id=$1',followId))[0].n)};
  };
  const cleanup=async()=>{
    for(const id of [followId,campaignId]){
      for(const table of ['follow_up_dispositions','follow_up_operator_actions','webhook_events','replies','sends','recipients','requests','definitions']){
        const column=table==='definitions'?'id':'campaign_id';
        await prisma.$executeRawUnsafe('DELETE FROM campaigns.'+table+' WHERE '+column+'=$1',id);
      }
    }
    await prisma.$executeRawUnsafe('DELETE FROM campaigns.sender_operator_actions WHERE generation IN ($1,$2,$3)',pauseGeneration,holdGeneration,globalGeneration);
    await prisma.$executeRawUnsafe('DELETE FROM campaigns.sender_pauses WHERE instance_id=$1 AND generation=$2',a.id,pauseGeneration);
    await prisma.$executeRawUnsafe("DELETE FROM campaigns.unattributed_optout_holds WHERE generation IN ($1,$2)",holdGeneration,globalGeneration);
    await prisma.$executeRawUnsafe('DELETE FROM campaigns.suppressions WHERE phone=$1',phones.stop);
    for(const id of archiveAccounts.values()){
      await prisma.archiveMessageRevision.deleteMany({where:{accountId:id}});
      await prisma.archiveMessage.deleteMany({where:{accountId:id}});
      await prisma.archiveAccount.delete({where:{id}});
    }
    await prisma.message.delete({where:{id:retroMessage.id}});
    for(const instance of [a,b]){
      await prisma.recipientEngagement.deleteMany({where:{instanceId:instance.id}});
      await prisma.chat.deleteMany({where:{instanceId:instance.id}});
      await prisma.contact.deleteMany({where:{instanceId:instance.id}});
    }
    await prisma.settingsTemplateBinding.deleteMany({where:{templateId:{in:templateIds}}});
    await prisma.settingsTemplate.deleteMany({where:{id:{in:templateIds}}});
  };
  return {api,campaignId,followId,a,b,countSends,countWrites,cleanup};
}

/** Real Chromium against the exact packaged manager + its loopback API and disposable DB. */
export async function testCampaignOperatorBrowser({base,apiKey,prisma,evidenceDir,instances}) {
  assert.equal(new URL(base).hostname,'127.0.0.1','Loopback fixture only');
  assert(evidenceDir,'Fixture evidence directory required'); mkdirSync(evidenceDir,{recursive:true});
  const root=process.env.PLAYWRIGHT_FIXTURE_ROOT; assert(root,'Disposable browser fixture required');
  const {chromium}=createRequire(resolve(root,'package.json'))('playwright');
  const browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE}:{}),args:['--no-sandbox']});
  const checks=[],http=[],unsafe=[],errors=[],failures=[];
  const scrub=x=>String(x).replaceAll(apiKey,'[FIXTURE_KEY]').replace(/(?:postgresql|mysql|redis):\/\/[^\s]+/g,'[FIXTURE_URI]');
  let fixture;
  try {
    fixture=await seed({base,apiKey,prisma,instances});
    const {api,campaignId,followId,a,b,countSends,countWrites}=fixture;
    assert.equal(await countSends(),5);
    const route='/campaigns/'+campaignId, routePrefix=route;
    // The Manager initializes all listed campaigns. Permit our two fixtures and only other known synthetic campaigns proven to have zero send rows. Auto-init on these cannot write outcomes or labels.
    const initializable=new Set([campaignId,followId]);
    const all=await api('/campaigns/');
    for(const campaign of all.campaigns){if(initializable.has(campaign.id))continue;const n=Number((await prisma.$queryRawUnsafe('SELECT count(*)::int AS n FROM campaigns.sends WHERE campaign_id=$1',campaign.id))[0].n);assert.equal(n,0,'Unexpected other fixture campaign has sends');initializable.add(campaign.id);}
    matrix: for(const [li,lang] of locales.entries()) for(const width of widths){
      const ctx=await browser.newContext({viewport:{width,height:960},acceptDownloads:true});
      const page=await ctx.newPage(); page.setDefaultTimeout(15000);
      const L=key=>words[key][li];
      const id=lang+'-'+width;
      const shot=async(name,target)=>{
        const file='operator-'+id+'-'+name+'.png';
        if(target){
          await target.waitFor({state:'visible'});
          await target.scrollIntoViewIfNeeded();
          await target.evaluate(el=>el.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'}));
          assert(await target.evaluate(el=>{
            const r=el.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
            if(r.width<=0||r.height<=0||x<0||x>=window.innerWidth||y<0||y>=window.innerHeight)return false;
            const hit=document.elementFromPoint(x,y);return !!hit&&(el.contains(hit)||hit.contains(el));
          }),'Screenshot target not in visible viewport: '+name);
        }
        await page.screenshot({path:join(evidenceDir,file),fullPage:!target,mask:[page.locator('input[type=password],input[name*=token i],input[name*=apikey i],#login-apiKey')]});return file;
      };
      const step=async(name,fn)=>{
        try{const detail=await fn(); const screenshot=await shot(name); checks.push({lang,width,name,result:'PASS',screenshot,...(detail||{})});}
        catch(error){const message=scrub(error?.message??error).slice(0,700);let screenshot=null;try{screenshot=await shot(name+'-FAIL');}catch{}failures.push({lang,width,name,message});checks.push({lang,width,name,result:'FAIL',message,screenshot});}
      };
      await page.addInitScript(language=>localStorage.setItem('i18nextLng',language),lang);
      await page.route('**/*',route=>{
        const url=new URL(route.request().url()),method=route.request().method();
        if(url.origin!==base)return route.abort();
        if(!['GET','HEAD','OPTIONS'].includes(method)){
          // Explicit browser mutation allowlist. Chat lookup and retro preview are read-only POSTs.
          const path=url.pathname;
          const authenticate=method==='POST'&&path==='/verify-creds'&&url.search===''&&route.request().headers().apikey===apiKey&&
            (()=>{try{const body=route.request().postDataJSON();return body!==null&&typeof body==='object'&&!Array.isArray(body)&&Object.keys(body).length===0;}catch{return false;}})();
          const initializer=method==='POST'&&[...initializable].some(campaign=>path==='/campaigns/'+encodeURIComponent(campaign)+'/replies/initialize-outcomes');
          const preview=method==='POST'&&path===routePrefix+'/retro-match/preview';
          const chatRead=method==='POST'&&[a,b].some(instance=>path==='/chat/findChats/'+encodeURIComponent(instance.name));
          const stateReview=method==='POST'&&path==='/campaigns/operator/sender-protection/resolve'&&
            (()=>{try{const body=route.request().postDataJSON();return body.action==='keep'&&body.target==='pause'&&body.instanceId===a.id;}catch{return false;}})();
          const outcome=method==='POST'&&path===routePrefix+'/recipients/'+encodeURIComponent(phones.ada)+'/outcome'&&lang==='el'&&width===1280;
          if(!authenticate&&!initializer&&!preview&&!chatRead&&!stateReview&&!outcome){
            unsafe.push({lang,width,method,path});return route.abort();
          }
        }
        return route.continue();
      });
      page.on('pageerror',error=>errors.push({lang,width,error:scrub(error.message)}));
      page.on('response',resp=>{const url=new URL(resp.url());if(url.origin===base&&url.pathname.startsWith('/campaigns'))http.push({lang,width,method:resp.request().method(),path:url.pathname,status:resp.status()});});
      try{
        await page.goto(base+'/manager/login',{waitUntil:'domcontentloaded'});
        await page.locator('#login-serverUrl').fill(base);await page.locator('#login-apiKey').fill(apiKey);
        await page.locator('button[type=submit]').click();await page.waitForURL(base+'/manager/',{timeout:20000});
        await page.goto(base+'/manager/campaigns',{waitUntil:'domcontentloaded'});
        const nav=page.getByRole('navigation',{name:L('views'),exact:true});await nav.waitFor();
        // Wait for this context's real auto-initialization to settle before auditing cancel/preview writes.
        await page.getByRole('button',{name:new RegExp(phones.ada.slice(1))}).waitFor();
        const initialWrites=await countWrites();
        assert.equal(initialWrites.outcomes,4,'Four confirmed non-pending conversations receive/retain a status');assert.equal(initialWrites.labelClaims,1);
        const go=async(key)=>{const btn=nav.getByRole('button',{name:L(key),exact:true});await btn.click();assert.equal(await btn.getAttribute('aria-current'),'page');};
        const row=phone=>page.getByRole('button',{name:new RegExp(phone.slice(1))});
        const visible=async(locator)=>{await locator.waitFor({state:'visible'});};
        const absent=async(locator)=>{await locator.waitFor({state:'hidden'});};
        await step('navigation-found',async()=>{
          assert.equal(await nav.getByRole('button').count(),6);
          for(const btn of await nav.getByRole('button').all()){
            const rect=await btn.boundingBox(); assert(rect&&rect.height>=44&&rect.width>=44,'Navigation touch target too small');
          }
          assert.equal(await nav.evaluate(el=>getComputedStyle(el).direction),lang==='he'?'rtl':'ltr');
          assert(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+2),'Page horizontal overflow');
          return {actualLogin:true,actualAutoInitializedOutcomeCount:initialWrites.outcomes,pendingLabelClaimCount:initialWrites.labelClaims};
        });
        await step('manage-paused-and-readiness',async()=>{
          await go('manage');const manage=page.getByRole('region',{name:L('manage'),exact:true});await visible(manage);
          await manage.getByRole('combobox',{name:L('campaign'),exact:true}).selectOption(campaignId);
          await visible(manage.getByText(new RegExp(L('paused'))).last());
          await visible(manage.getByRole('button',{name:L('viewReplies'),exact:true}));
          const numbers=await api(route+'/senders');
          assert.equal(numbers.senders.find(x=>x.id===a.id).enrolled,true);
          assert.equal(numbers.senders.find(x=>x.id===b.id).enrolled,false);
          assert.equal(numbers.senders.find(x=>x.id===b.id).ready,false);
          await visible(manage.getByText(a.name,{exact:true}).last());await visible(manage.getByText(b.name,{exact:true}).last());
          assert.equal((await api(route)).lifecycle??(await api('/campaigns/')).campaigns.find(x=>x.id===campaignId).state,'paused');
          return {state:'paused',enrolledA:true,pendingB:true,readyB:false};
        });
        await step('safety-actual-holds-and-cancels',async()=>{
          await go('manage');const region=page.getByRole('region',{name:L('safety'),exact:true});await visible(region);
          const toggle=region.getByRole('button',{name:L('openSafety'),exact:true});if(await toggle.getAttribute('aria-expanded')!=='true')await toggle.click();
          await visible(region.getByText(L('global'),{exact:true}));
          const cardA=region.locator('article').filter({hasText:a.name});await visible(cardA);
          const cardB=region.locator('article').filter({hasText:b.name});await visible(cardB);
          const review=region.getByRole('group',{name:L('reviewGroup'),exact:true});
          let counts=await countWrites();
          await cardA.getByRole('button',{name:L('releasePause'),exact:true}).click();
          await visible(review);assert(await review.getByRole('button',{name:L('confirm'),exact:true}).isDisabled());
          await review.scrollIntoViewIfNeeded();await shot('safety-release-pause-confirm-disabled',review.getByRole('button',{name:L('confirm'),exact:true}));
          await review.getByRole('button',{name:L('cancel'),exact:true}).click();await absent(review);
          await cardB.getByRole('button',{name:L('releaseHold'),exact:true}).click();await visible(review);
          await review.getByLabel(L('operator'),{exact:true}).fill('Fixture reviewer');
          await review.getByLabel(L('evidence'),{exact:true}).fill('Fixture evidence remains unresolved');
          assert(await review.getByRole('button',{name:L('confirm'),exact:true}).isDisabled());
          await review.scrollIntoViewIfNeeded();await shot('safety-hold-evidence-and-cancel',review.getByRole('button',{name:L('confirm'),exact:true}));
          await review.getByRole('button',{name:L('cancel'),exact:true}).click();await absent(review);
          await region.getByRole('button',{name:L('releaseGlobal'),exact:true}).click();await visible(review);
          await review.getByLabel(L('operator'),{exact:true}).fill('Fixture reviewer');
          await review.getByLabel(L('evidence'),{exact:true}).fill('Fixture evidence remains unresolved');
          assert(await review.getByRole('button',{name:L('confirm'),exact:true}).isDisabled());
          await review.scrollIntoViewIfNeeded();await shot('safety-global-release-disabled',review.getByRole('button',{name:L('confirm'),exact:true}));
          // Check a stale verification is deliberately discarded on outer collapse; never submit release.
          await review.locator('input[type=checkbox]').first().check();
          assert(await review.getByRole('button',{name:L('confirm'),exact:true}).isEnabled());
          await toggle.click();assert.equal(await toggle.getAttribute('aria-expanded'),'false');await toggle.click();
          await absent(review);assert.deepEqual(await countWrites(),counts,'Collapse/reopen must not write evidence');
          await region.getByRole('button',{name:L('releaseGlobal'),exact:true}).click();await visible(review);
          assert.equal(await review.getByLabel(L('operator'),{exact:true}).inputValue(),'');
          assert.equal(await review.getByLabel(L('evidence'),{exact:true}).inputValue(),'');
          assert(!(await review.locator('input[type=checkbox]').first().isChecked()));
          assert(await review.getByRole('button',{name:L('confirm'),exact:true}).isDisabled());
          await review.scrollIntoViewIfNeeded();await shot('safety-collapse-reset-fresh-disabled',review.getByRole('button',{name:L('confirm'),exact:true}));
          await review.getByRole('button',{name:L('cancel'),exact:true}).click();await absent(review);
          const follow=region.locator('article').filter({hasText:followName});await visible(follow);
          await follow.getByRole('button',{name:L('reviewSkip'),exact:true}).click();await visible(review);
          assert(await review.getByRole('button',{name:L('confirm'),exact:true}).isDisabled());
          await review.scrollIntoViewIfNeeded();await shot('safety-followup-skip-review',review.getByRole('button',{name:L('confirm'),exact:true}));
          await review.getByRole('button',{name:L('cancel'),exact:true}).click();await absent(review);
          assert.deepEqual(await countWrites(),counts,'Cancel should not write audit or send history');
          if(width===1280){
            await cardA.getByRole('button',{name:L('keepPause'),exact:true}).click();await visible(review);
            const actor='Fixture reviewer '+lang;
            await review.getByLabel(L('operator'),{exact:true}).fill(actor);
            await review.getByLabel(L('evidence'),{exact:true}).fill('Synthetic fixture: retain the existing protective pause');
            await review.getByRole('button',{name:L('confirm'),exact:true}).click();
            await visible(region.getByText(L('recorded'),{exact:true}));await absent(review);
            const audit=await api('/campaigns/operator/sender-protection/audit?instanceId='+encodeURIComponent(a.id));
            assert(audit.some(entry=>entry.operator===actor&&entry.action==='keep'&&entry.outcome==='kept'));
            assert.equal((await countWrites()).operatorActions,counts.operatorActions+1);
            await cardA.getByRole('button',{name:L('keepPause'),exact:true}).click();
            await review.getByRole('button',{name:L('audit'),exact:true}).click();await visible(review.getByText(actor,{exact:false}).last());
            await review.scrollIntoViewIfNeeded();await shot('safety-kept-pause-audit',review.getByText(actor,{exact:false}).last());
            await review.getByRole('button',{name:L('cancel'),exact:true}).click();await absent(review);
          }
          const overview=await api('/campaigns/operator/sender-protection');
          assert(overview.globalHold);assert(overview.numbers.find(x=>x.instanceId===a.id).pause);
          assert(overview.numbers.find(x=>x.instanceId===b.id).hold);
          await toggle.click();assert.equal(await toggle.getAttribute('aria-expanded'),'false');await toggle.click();
          return {reviewCancelsNoWrites:true,keptOnly:width===1280,releaseAndSkipNotRun:true};
        });
        await step('planning-real-readonly',async()=>{
          await go('planningNav');const section=page.getByRole('region',{name:L('planning'),exact:true});await visible(section);
          const count=await countWrites();
          await section.getByRole('combobox',{name:L('previewCampaign'),exact:true}).selectOption(campaignId);
          await visible(section.getByText(L('previewReadOnly'),{exact:true}));
          await visible(section.getByText(phones.pending,{exact:true}).first());
          const preview=await api(route+'/preview');assert(preview.assignments.some(x=>x.phone===phones.pending));
          assert.equal(preview.assignedCount,0,'Closed held fixture must not have an assignment');
          assert.deepEqual(await countWrites(),count,'Planning must not persist sends or operator effects');
          return {realRecipientCount:preview.recipientCount,assigned:preview.assignedCount,noWrites:true};
        });
        await step('retro-history-preview-only',async()=>{
          await go('retro');await page.getByLabel(L('retroCampaign'),{exact:true}).selectOption(campaignId);
          const n=await countWrites();await page.getByRole('button',{name:L('previewMatches'),exact:true}).click();
          const item=page.getByRole('checkbox',{name:new RegExp(phones.retro.slice(1))});
          await visible(item);
          if(width===768){
            const scroller=page.getByRole('region',{name:L('retroTable'),exact:true});await visible(scroller);await scroller.scrollIntoViewIfNeeded();
            const position=await scroller.evaluate(el=>{
              const prior=el.scrollLeft,max=el.scrollWidth-el.clientWidth;
              el.scrollLeft=getComputedStyle(el).direction==='rtl'?-max:max;
              return {prior,max,current:el.scrollLeft};
            });
            assert(position.max>0&&Math.abs(position.current)>=position.max-1,'Local retro table did not reach far horizontal edge');
            const farColumn=scroller.getByRole('columnheader',{name:L('messageId'),exact:true});await visible(farColumn);
            await shot('retro-far-horizontal-edge',farColumn);
            await scroller.evaluate((el,prior)=>{el.scrollLeft=prior;},position.prior);
          }
          await item.check();assert(await item.isChecked());await shot('retro-selected-not-approved');
          await item.uncheck();assert(!(await item.isChecked()));
          assert.deepEqual(await countWrites(),n);return {actualHistoricalMatch:true,approvalNotRun:true,localFarEdgeChecked:width===768};
        });
        await step('replies-real-filters-and-quick-draft',async()=>{
          await go('manage');const manage=page.getByRole('region',{name:L('manage'),exact:true});
          await manage.getByRole('combobox',{name:L('campaign'),exact:true}).selectOption(campaignId);
          await manage.getByRole('button',{name:L('viewReplies'),exact:true}).click();
          await visible(row(phones.ada));await visible(row(phones.ben));await visible(row(phones.activity));
          await absent(row(phones.noReply));assert(await page.getByLabel(L('filter'),{exact:true}).isChecked());
          assert((await row(phones.activity).innerText()).includes(L('activity')));
          assert(!(await row(phones.activity).innerText()).includes(L('followStatus')),'Pending claim must not invent an outcome');
          const actualRows=await api(route+'/replies');assert.equal(actualRows.conversations.find(x=>x.phone===phones.activity).outcomeStatusId,null);
          const search=page.getByLabel(L('search'),{exact:true});await search.fill('Fixture Ada');await visible(row(phones.ada));await absent(row(phones.ben));
          await search.fill('+1 (202) 555-0932');await visible(row(phones.ben));await absent(row(phones.ada));await search.clear();
          const status=page.getByLabel(L('status'),{exact:true});await status.selectOption('successful');await visible(row(phones.ben));await absent(row(phones.ada));await status.selectOption('');
          await page.getByLabel(L('filter'),{exact:true}).uncheck();await visible(row(phones.noReply));await page.getByLabel(L('filter'),{exact:true}).check();
          await page.getByLabel(L('unread'),{exact:true}).check();
          const unreadHelp=page.getByText(lang==='en'?'Unread counts are for the whole chat. Opening a conversation here does not mark it read.':lang==='he'?'מספר ההודעות שלא נקראו מתייחס לכל השיחה. פתיחת השיחה כאן אינה מסמנת אותה כנקראה.':/ολόκληρη τη συνομιλία|ολόκληρης της συνομιλίας|όλη τη συνομιλία/i).first();
          await visible(unreadHelp);await shot('replies-unread-helper');
          await page.getByLabel(L('unread'),{exact:true}).uncheck();
          await row(phones.ada).click();
          const selected=page.getByRole('article',{name:L('selected'),exact:true});await visible(selected);
          const log=page.getByRole('log');await visible(log.getByText('Fixture Ada replied once',{exact:true}));
          assert.equal(await log.getByText('Fixture Ada replied once',{exact:true}).count(),1);
          await visible(log.getByText(new RegExp(L('marker'))));
          assert((await log.getByText(new RegExp(L('marker'))).innerText()).includes(campaignName),'Campaign marker must name the campaign');
          await absent(log.getByText('Fixture earlier 00',{exact:true}));
          await selected.getByRole('button',{name:L('older'),exact:true}).click();
          await visible(log.getByText('Fixture earlier 00',{exact:true}));
          assert.equal(await log.getByText('Fixture Ada replied once',{exact:true}).count(),1);
          assert((await log.innerText()).indexOf('Fixture earlier 00')<(await log.innerText()).indexOf(L('marker')));
          await log.getByText('Fixture earlier 00',{exact:true}).scrollIntoViewIfNeeded();await shot('replies-history-paginated');
          const writesBeforeDraft=await countWrites();
          const composer=selected.getByRole('textbox',{name:L('composer'),exact:true});await composer.fill('Fixture unsent draft');
          const quick=selected.locator('summary').filter({hasText:L('quick')});await quick.click();
          const newQuick=selected.getByLabel(L('newQuick'),{exact:true});await newQuick.fill('Fixture quick note');
          await selected.getByRole('button',{name:L('addQuick'),exact:true}).click();
          await selected.getByRole('button',{name:'Fixture quick note',exact:true}).click();
          assert.equal(await composer.inputValue(),'Fixture unsent draft\nFixture quick note');
          await shot('replies-quick-draft-not-sent');
          await selected.getByRole('button',{name:L('removeQuick')+'Fixture quick note',exact:true}).click();
          await selected.getByRole('button',{name:L('back'),exact:true}).click();await visible(row(phones.ada));
          await row(phones.ada).click();await visible(composer);assert.equal(await composer.inputValue(),'Fixture unsent draft\nFixture quick note');
          const variableToggle=selected.locator('summary').filter({hasText:L('replyVariables')});await variableToggle.click();
          const variableSelect=selected.getByRole('combobox',{name:L('variable'),exact:true});
          await variableSelect.selectOption('recipient.phone');
          const canonicalValue=selected.getByLabel(L('valueToInsert'),{exact:true});
          assert(await canonicalValue.isDisabled(),'Protected canonical number must not be editable as a variable');
          await selected.getByRole('button',{name:L('insertValue'),exact:true}).click();
          assert.equal(await canonicalValue.getAttribute('placeholder'),phones.ada);
          assert((await composer.inputValue()).includes(phones.ada),'Actual saved canonical phone should be inserted into the unsent draft');
          await shot('replies-variable-picker');
          await composer.press('Escape');await visible(row(phones.ada));await absent(composer);
          await row(phones.stop).click();await visible(selected.getByText(L('optOut'),{exact:true}));await absent(composer);await shot('replies-opted-out-composer-disabled');
          await selected.getByRole('button',{name:L('back'),exact:true}).click();
          assert.equal(await countSends(),5,'No message send or admission performed');
          assert.deepEqual(await countWrites(),writesBeforeDraft,'Opening history, filters, variables and a quick draft must not write database outcomes or sends');
          return {realRepliedAndAnswered:true,nameAndPhoneSearch:true,unrepliedExcluded:true,pendingClaimNotGuessed:true,historyDedupe:true,olderPage:true,quickDraftPersistedWithinPage:true,canonicalReplyVariableInserted:true,optOutReplyDisabled:true,sendNotRun:true};
        });
        await step('statistics-real-results-and-exports',async()=>{
          await go('stats');const section=page.getByRole('region',{name:L('statRegion'),exact:true});await visible(section);
          await section.getByRole('combobox',{name:L('statCampaign'),exact:true}).selectOption(campaignId);
          const totals=section.locator('dl[aria-label="'+L('totals')+'"]').first();
          await visible(totals);
          const stats=await api(route+'/stats');const result=await api(route+'/results');
          assert.equal(stats.totals.recipients,result.rows.length);assert.equal(stats.totals.recipients,6);assert.equal(stats.totals.sent,5);
          assert.equal(stats.totals.replied,result.rows.filter(row=>row.replied).length);
          assert.equal(stats.totals.successes,result.rows.filter(row=>row.countsAsSuccess).length);
          for(const [word,n] of [['recipients',6],['sent',5],['replied',stats.totals.replied],['successful',stats.totals.successes]]){
            const tile=totals.getByText(L(word),{exact:true}).locator('xpath=..');
            await visible(tile);assert.equal((await tile.locator('dd').first().textContent()).trim(),String(n));
          }
          const numberBreakdown=section.getByRole('region',{name:L('byNumber'),exact:true});await visible(numberBreakdown);
          assert(stats.byInstance.some(row=>!row.instanceId),'Fixture needs one unassigned recipient for statistics');
          await visible(numberBreakdown.getByRole(width===1280?'rowheader':'heading',{name:L('unassigned'),exact:true}));
          const percent=new Intl.NumberFormat(lang,{style:'percent',minimumFractionDigits:0,maximumFractionDigits:1});
          for(const [statusId,word] of [['successful','successfulStatus'],['needs-follow-up','followStatus'],[null,'unmarkedStatus']]){
            const bucket=stats.outcomes.find(row=>row.statusId===statusId);assert(bucket,'Missing API status bucket '+statusId);
            await visible(section.getByText(L(word)+': '+bucket.count+' · '+percent.format(bucket.rate),{exact:true}));
          }
          if(lang!=='en')assert(!(await section.innerText()).includes('Needs follow-up:'),'English default status leaked in localized statistics');
          const buttons=['csv','json'].map(k=>section.getByRole('button',{name:L(k),exact:true}));
          for(const btn of buttons){await visible(btn);const rect=await btn.boundingBox();assert(rect&&rect.height>=44);}
          if(width===1280){
            for(const [i,format] of ['csv','json'].entries()){
              const event=page.waitForEvent('download');await buttons[i].click();const file=await event;
              const path=await file.path();assert(path);const raw=readFileSync(path,'utf8');
              for(const row of result.rows)assert(raw.includes(row.phone)||raw.includes(row.phone.slice(1)),'Missing exported recipient');
              if(format==='json')assert.equal(JSON.parse(raw).rows.length,result.rows.length);
            }
          }
          assert(!(await section.innerText()).includes('T00:00:00'),'Raw ISO timestamp exposed');
          return {realTotals:stats.totals,jsonCsvDownloads:width===1280,exportRows:result.rows.length,localizedStatusRates:true,unassignedSenderLabel:true};
        });
        if(lang==='el'&&width===1280)await step('outcome-actual-save-readback',async()=>{
          await go('replies');await page.getByLabel(L('campaign'),{exact:true}).selectOption(campaignId);
          await visible(row(phones.ada));const path=route+'/recipients/'+encodeURIComponent(phones.ada)+'/outcome';
          const prior=await api(path);await row(phones.ada).click();
          const selected=page.getByRole('article',{name:L('selected'),exact:true});await visible(selected);
          await selected.getByLabel(L('outcome'),{exact:true}).selectOption(customStatus.id);
          await selected.getByLabel(L('outcomeNote'),{exact:true}).fill('Fixture operator confirmed the synthetic case');
          await selected.getByLabel(L('markedBy'),{exact:true}).fill('Fixture operator');
          const save=selected.getByRole('button',{name:L('saveOutcome'),exact:true});
          const submitted=page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname===path);
          await save.click();assert.equal((await submitted).status(),201);
          const next=await api(path);assert.equal(next.current.statusId,customStatus.id);assert.equal(next.history.length,prior.history.length+1);assert.equal(next.current.markedBy,'Fixture operator');
          await visible(selected.locator('header').getByText(customStatus.name,{exact:true}));
          const statusSelect=selected.getByLabel(L('outcome'),{exact:true});await visible(statusSelect);assert.equal(await statusSelect.inputValue(),customStatus.id);
          await shot('outcome-actual-save-visible',selected.locator('header').getByText(customStatus.name,{exact:true}));
          await selected.getByRole('button',{name:L('back'),exact:true}).click();await visible(row(phones.ada));await visible(row(phones.ada).getByText(customStatus.name,{exact:true}));assert((await row(phones.ada).innerText()).includes(customStatus.name));
          return {before:prior.history.length,after:next.history.length,statusId:customStatus.id,persisted:true};
        });
      } catch(error){failures.push({lang,width,name:'matrix-setup',message:scrub(error?.message??error).slice(0,700)});break matrix;}
      finally{await ctx.close();}
    }
    assert.equal(await countSends(),5,'Read-only operator journey must not create campaign sends');
    assert.deepEqual(unsafe,[],'Unsafe operations attempted by browser');
    assert.deepEqual(errors,[],'Unexpected browser errors');
  } finally {
    writeFileSync(join(evidenceDir,'operator-interactive-ledger.json'),JSON.stringify({base:'loopback only',fixture:'closed account-free synthetic DB',checks,http,unsafe,errors,failures,unrunMatrix:locales.flatMap(lang=>widths.map(width=>({lang,width}))).filter(cell=>!checks.some(row=>row.lang===cell.lang&&row.width===cell.width)&&!failures.some(row=>row.lang===cell.lang&&row.width===cell.width)),notRun:['live provider sends','reply Send','campaign Start/Pause/Resume/Cancel','sender enrollment','release/false-positive confirmation','retro approval','follow-up skip confirmation'],screenshotsExcludeLogin:true},null,2));
    await browser.close();
    if(fixture)await fixture.cleanup();
  }
  assert.deepEqual(failures,[],'Actual packaged browser operator checks failed; inspect operator-interactive-ledger.json');
  console.log('CAMPAIGN_OPERATOR_BROWSER_GATE_OK '+JSON.stringify({checks:checks.length,locales,widths,noProviderTraffic:true}));
}
