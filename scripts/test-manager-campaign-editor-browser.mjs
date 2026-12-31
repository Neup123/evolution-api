import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve, join } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";

// User-facing exact locale labels; route values remain separate.
const labels = {
  "Manage campaigns": [
    "ניהול קמפיינים",
    "Διαχείριση καμπανιών"
  ],
  "Campaign": [
    "קמפיין",
    "Καμπάνια"
  ],
  "Edit draft": [
    "עריכת טיוטה",
    "Επεξεργασία πρόχειρου"
  ],
  "Delete draft": [
    "מחיקת טיוטה",
    "Διαγραφή πρόχειρου"
  ],
  "Confirm deletion": [
    "אישור מחיקה",
    "Επιβεβαίωση διαγραφής"
  ],
  "Cancel": [
    "ביטול",
    "Ακύρωση"
  ],
  "Save changes": [
    "שמירת שינויים",
    "Αποθήκευση αλλαγών"
  ],
  "Cancel edit": [
    "ביטול עריכה",
    "Ακύρωση επεξεργασίας"
  ],
  "Campaign creation draft": [
    "טיוטת קמפיין",
    "Πρόχειρο καμπάνιας"
  ],
  "Campaign name": [
    "שם הקמפיין",
    "Όνομα καμπάνιας"
  ],
  "Daily cap per number": [
    "מכסה יומית למספר",
    "Ημερήσιο όριο ανά αριθμό"
  ],
  "Opt-out pause threshold (%)": [
    "סף השהיה בעקבות הסרות (%)",
    "Όριο παύσης εξαιρέσεων (%)"
  ],
  "Cross-campaign cooldown (days)": [
    "השהיה בין קמפיינים (ימים)",
    "Αναμονή μεταξύ καμπανιών (ημέρες)"
  ],
  "Start date": [
    "תאריך התחלה",
    "Ημερομηνία έναρξης"
  ],
  "End date": [
    "תאריך סיום",
    "Ημερομηνία λήξης"
  ],
  "Start hour": [
    "שעת התחלה",
    "Ώρα έναρξης"
  ],
  "End hour": [
    "שעת סיום",
    "Ώρα λήξης"
  ],
  "Follow-up to campaign (optional)": [
    "המשך לקמפיין (רשות)",
    "Συνέχεια καμπάνιας (προαιρετικό)"
  ],
  "Template language": [
    "שפת התבנית",
    "Γλώσσα προτύπου"
  ],
  "Fallback language": [
    "שפת גיבוי",
    "Εναλλακτική γλώσσα"
  ],
  "Add language code": [
    "הוספת קוד שפה",
    "Προσθήκη κωδικού γλώσσας"
  ],
  "Add language": [
    "הוספת שפה",
    "Προσθήκη γλώσσας"
  ],
  "Remove language": [
    "הסרת שפה",
    "Αφαίρεση γλώσσας"
  ],
  "Message template": [
    "תבנית הודעה",
    "Πρότυπο μηνύματος"
  ],
  "Message preview": [
    "תצוגת הודעה",
    "Προεπισκόπηση μηνύματος"
  ],
  "Opt-out line": [
    "שורת הסרה",
    "Γραμμή εξαίρεσης"
  ],
  "Opt-out keywords": [
    "מילות מפתח להסרה",
    "Λέξεις-κλειδιά εξαίρεσης"
  ],
  "Request link preview": [
    "בקשת תצוגה מקדימה לקישור",
    "Αίτημα προεπισκόπησης συνδέσμου"
  ],
  "Button ID": [
    "מזהה כפתור",
    "Αναγνωριστικό κουμπιού"
  ],
  "Button label": [
    "תווית הכפתור",
    "Ετικέτα κουμπιού"
  ],
  "Add button": [
    "הוספת כפתור",
    "Προσθήκη κουμπιού"
  ],
  "Remove button ": [
    "הסרת כפתור ",
    "Αφαίρεση κουμπιού "
  ],
  "Campaign variables": [
    "משתני קמפיין",
    "Μεταβλητές καμπάνιας"
  ],
  "Variable source": [
    "מקור המשתנה",
    "Πηγή μεταβλητής"
  ],
  "Variable name": [
    "שם המשתנה",
    "Όνομα μεταβλητής"
  ],
  "Default value": [
    "ערך ברירת מחדל",
    "Προεπιλεγμένη τιμή"
  ],
  "Advanced": [
    "מתקדם",
    "Για προχωρημένους"
  ],
  "Insert variable": [
    "הוספת משתנה",
    "Εισαγωγή μεταβλητής"
  ],
  "Hourly cap (optional)": [
    "מכסה שעתית (רשות)",
    "Ωριαίο όριο (προαιρετικό)"
  ],
  "Warm-up start (UTC, optional)": [
    "תחילת חימום (UTC, רשות)",
    "Έναρξη προθέρμανσης (UTC, προαιρετικό)"
  ],
  "Warm-up daily caps, comma-separated": [
    "מכסות חימום יומיות, מופרדות בפסיקים",
    "Ημερήσια όρια προθέρμανσης, χωρισμένα με κόμμα"
  ],
  "Distribution rules": [
    "כללי חלוקה",
    "Κανόνες κατανομής"
  ],
  "Language matching": [
    "התאמת שפה",
    "Αντιστοίχιση γλώσσας"
  ],
  "Region matching": [
    "התאמת אזור",
    "Αντιστοίχιση περιοχής"
  ],
  "Recipient language": [
    "שפת הנמען",
    "Γλώσσα παραλήπτη"
  ],
  "Sender language": [
    "שפת השולח",
    "Γλώσσα αποστολέα"
  ],
  "Recipient region": [
    "אזור הנמען",
    "Περιοχή παραλήπτη"
  ],
  "Sender region": [
    "אזור השולח",
    "Περιοχή αποστολέα"
  ],
  "Audience sources": [
    "מקורות קהל",
    "Πηγές κοινού"
  ],
  "Imported recipient list": [
    "רשימת נמענים מיובאת",
    "Εισαγόμενη λίστα παραληπτών"
  ],
  "Existing contacts and chats": [
    "אנשי קשר ושיחות קיימים",
    "Υπάρχουσες επαφές και συνομιλίες"
  ],
  "Combine sources": [
    "שילוב מקורות",
    "Συνδυασμός πηγών"
  ],
  "Recipient safety": [
    "בטיחות נמענים",
    "Ασφάλεια παραληπτών"
  ],
  "Save campaign": [
    "שמירת קמפיין",
    "Αποθήκευση καμπάνιας"
  ],
  "Campaign saved and templates verified:": [
    "הקמפיין נשמר והתבניות אומתו:",
    "Η καμπάνια αποθηκεύτηκε και τα πρότυπα επαληθεύτηκαν:"
  ],
  "Use default window": [
    "שימוש בשעות ברירת המחדל",
    "Χρήση προεπιλεγμένου ωραρίου"
  ],
  "New variable name": [
    "שם משתנה חדש",
    "Όνομα νέας μεταβλητής"
  ],
  "Recipient variable": [
    "משתנה נמען",
    "Μεταβλητή παραλήπτη"
  ],
  "Advanced campaign settings": [
    "הגדרות קמפיין מתקדמות",
    "Προχωρημένες ρυθμίσεις καμπάνιας"
  ],
  "Action": [
    "פעולה",
    "Ενέργεια"
  ],
  "Webhook URL": [
    "כתובת Webhook",
    "URL webhook"
  ],
  "New signing secret": [
    "מפתח חתימה חדש",
    "Νέο μυστικό υπογραφής"
  ],
  "Enable inbound trigger": [
    "הפעלת תגובה לפנייה נכנסת",
    "Ενεργοποίηση εισερχόμενης απόκρισης"
  ],
  "Message": [
    "הודעה",
    "Μήνυμα"
  ],
  "Delay": [
    "זמן המתנה",
    "Καθυστέρηση"
  ],
  "Unit": [
    "יחידת זמן",
    "Μονάδα"
  ],
  "Existing recipients": [
    "נמענים קיימים",
    "Υπάρχοντες παραλήπτες"
  ],
  "New recipients": [
    "נמענים חדשים",
    "Νέοι παραλήπτες"
  ],
  "Inbound message": [
    "הודעה לפנייה נכנסת",
    "Εισερχόμενο μήνυμα"
  ],
  "Settings templates": [
    "תבניות הגדרות",
    "Πρότυπα ρυθμίσεων"
  ],
  "New template": [
    "תבנית חדשה",
    "Νέο πρότυπο"
  ],
  "Edit template": [
    "עריכת תבנית",
    "Επεξεργασία προτύπου"
  ],
  "Close": [
    "סגירה",
    "Κλείσιμο"
  ],
  "Save template": [
    "שמירת תבנית",
    "Αποθήκευση προτύπου"
  ],
  "Template name": [
    "שם התבנית",
    "Όνομα προτύπου"
  ],
  "Automation safety & pacing": [
    "בטיחות וקצב שליחה",
    "Ασφάλεια και ρυθμός αποστολής"
  ],
  "Current template waits": [
    "ההמתנות הנוכחיות בתבנית",
    "Τρέχουσες αναμονές προτύπου"
  ],
  "Configure campaign number policy": [
    "הגדרת מדיניות קמפיין למספר",
    "Ρύθμιση πολιτικής καμπανιών για τον αριθμό"
  ],
  "Allow campaigns to use this number": [
    "אפשר שימוש במספר בקמפיינים",
    "Να επιτρέπεται η χρήση του αριθμού σε καμπάνιες"
  ],
  "Warm-up start (UTC)": [
    "תחילת חימום (UTC)",
    "Έναρξη προθέρμανσης (UTC)"
  ],
  "Warm-up daily caps": [
    "מכסות חימום יומיות",
    "Ημερήσια όρια προθέρμανσης"
  ],
  "Enable quiet hours": [
    "הפעלת שעות שקטות",
    "Ενεργοποίηση ωρών ησυχίας"
  ],
  "Limit messages to new or inactive contacts": [
    "הגבלת הודעות לאנשי קשר חדשים או לא פעילים",
    "Περιορισμός μηνυμάτων προς νέες ή ανενεργές επαφές"
  ],
  "Require an allowed recipient": [
    "שליחה רק לנמענים מורשים",
    "Αποστολή μόνο σε επιτρεπόμενους παραλήπτες"
  ],
  "Block duplicate or similar text": [
    "חסימת טקסט זהה או דומה",
    "Αποκλεισμός ίδιου ή παρόμοιου κειμένου"
  ],
  "Pause after consecutive failures": [
    "השהיה לאחר כשלים רצופים",
    "Παύση μετά από συνεχόμενες αποτυχίες"
  ],
  "Calculate typing duration for photo and video captions too": [
    "חישוב משך הקלדה גם לכיתובי תמונות וסרטונים",
    "Υπολογισμός διάρκειας και για λεζάντες φωτογραφιών ή βίντεο"
  ],
  "Advanced: edit blocked recipient IDs": [
    "מתקדם: עריכת מזהי נמענים חסומים",
    "Για προχωρημένους: επεξεργασία αναγνωριστικών αποκλεισμένων παραληπτών"
  ],
  "Advanced: edit allowed recipient IDs": [
    "מתקדם: עריכת מזהי נמענים מורשים",
    "Για προχωρημένους: επεξεργασία αναγνωριστικών επιτρεπόμενων παραληπτών"
  ],
  "Advanced: edit cache rules as JSON": [
    "מתקדם: עריכת כללי מטמון ב־JSON",
    "Για προχωρημένους: κανόνες cache σε JSON"
  ],
  "Find recipients and cache methods in an instance": [
    "חיפוש נמענים ופעולות מטמון במספר",
    "Εύρεση παραληπτών και λειτουργιών cache σε αριθμό"
  ],
  "Edit": [
    "עריכה",
    "Επεξεργασία"
  ],
  "Duplicate": [
    "שכפול",
    "Αντιγραφή"
  ],
  "Delete": [
    "מחיקה",
    "Διαγραφή"
  ],
  "Search templates": [
    "חיפוש תבניות",
    "Αναζήτηση προτύπων"
  ],
  "Download advanced configuration (JSON)": [
    "הורדת הגדרות מתקדמות (JSON)",
    "Λήψη σύνθετων ρυθμίσεων (JSON)"
  ],
  "Sending limits": [
    "מגבלות שליחה",
    "Όρια αποστολής"
  ],
  "Local data cache": [
    "מטמון נתונים מקומי",
    "Τοπική cache δεδομένων"
  ],
  "Limits for new or inactive contacts": [
    "מגבלות לאנשי קשר חדשים או לא פעילים",
    "Όρια για νέες ή ανενεργές επαφές"
  ],
  "Quiet hours and suppression": [
    "שעות שקטות וחסימת נמענים",
    "Ώρες ησυχίας και αποκλεισμός παραληπτών"
  ],
  "Duplicate and failure protection": [
    "הגנה מכפילויות ומכשלי שליחה",
    "Προστασία από διπλότυπα και αποτυχίες"
  ],
  "Campaign number protections": [
    "הגנות קמפיין למספר",
    "Προστασία αριθμού για καμπάνιες"
  ],
  "Create campaign": [
    "יצירת קמפיין",
    "Δημιουργία καμπάνιας"
  ],
  "Sign out": [
    "התנתקות",
    "Αποσύνδεση"
  ],
  "English": [
    "אנגלית",
    "Αγγλικά"
  ],
  "Language": [
    "שפה",
    "Γλώσσα"
  ]
};

const draftName='operator-editor-handoff-draft';
const templateName='operator-editor-handoff-template';
const updatedName=draftName+' edited';
const widths=[360,768,1280];
const languages=['en','he','el'];
const local=(key,language)=>language==='en'?key:labels[key]?.[language==='he'?0:1]??key;
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(fn,message,timeout=12000){const start=Date.now();while(Date.now()-start<timeout){if(await fn())return;await delay(60);}throw new Error(message);}

export async function testCampaignEditorBrowser({base,apiKey,prisma,evidenceDir,instances}) {
  assert.equal(new URL(base).hostname,'127.0.0.1','Disposable loopback fixture only');
  assert.equal(process.env.CAMPAIGN_DISPATCH_ENABLED,'false','Dispatch disabled in disposable server environment');
  assert(prisma&&instances?.length,'Closed synthetic instance and temporary DB required');
  const root=process.env.PLAYWRIGHT_FIXTURE_ROOT;assert(root,'Disposable browser fixture required');
  const {chromium}=createRequire(resolve(root,'package.json'))('playwright');
  const out=join(evidenceDir,'editor');mkdirSync(out,{recursive:true});
  const ledger=[],writes=[],blocked=[],errors=[],sectionErrors=[],knownCampaigns=new Set();let language='en',width=1280,ownId='',templateId='';
  const browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE}:{}),args:['--no-sandbox']});
  const page=await browser.newPage({viewport:{width,height:900},serviceWorkers:'block'});
  page.setDefaultTimeout(12000);
  const t=key=>local(key,language);
  const button=(key,scope=page)=>scope.getByRole('button',{name:t(key),exact:true});
  // A native select nested in a label can contribute its option text to Playwright's
  // label lookup. Match the exact operator-visible label's own text nodes, excluding
  // child select options/textarea contents. The fallback is a real adjacent native
  // form control, never an approximate text match or forced click.
  const fieldLabel=(text,scope=page)=>{
    const literal=JSON.stringify(text);
    const native=scope.locator(`xpath=.//label[normalize-space(concat(text()[1],text()[2],text()[3],text()[4],text()[5],text()[6]))=${literal}]/*[self::select or self::input or self::textarea]`);
    return scope.getByLabel(text,{exact:true}).or(native);
  };
  const lab=(key,scope=page)=>fieldLabel(t(key),scope);
  const region=key=>page.getByRole('region',{name:t(key),exact:true});
  const redact=value=>String(value).replaceAll(apiKey,'[FIXTURE_KEY]');
  const saveLedger=()=>writeFileSync(join(out,'actions.json'),JSON.stringify({fixture:'actual packaged Manager browser and disposable loopback API/DB; no mocked responses, no sending',actions:ledger,writes,blockedOrigins:[...new Set(blocked.filter(x=>x.startsWith('http')))],blockedMutations:blocked.filter(x=>!x.startsWith('http')),errors,sectionErrors},null,2));
  const record=(action,control,extra={})=>{ledger.push({language,width,action,control,...extra});saveLedger();};
  const visible=async(target)=>{await target.waitFor({state:'visible'});await target.scrollIntoViewIfNeeded();const box=await target.boundingBox();assert(box&&box.x<width&&box.x+box.width>0&&box.y<900&&box.y+box.height>0,'Control must intersect actual browser viewport');return {x:Math.round(box.x),y:Math.round(box.y),width:Math.round(box.width),height:Math.round(box.height)};};
  const click=async(target,control)=>{const box=await visible(target);await target.click();record('click',control,{bounds:box});};
  const fill=async(target,value,control)=>{const box=await visible(target);await target.fill(String(value));assert.equal(await target.inputValue(),String(value));record('fill',control,{bounds:box,valueVerified:true});};
  const select=async(target,value,control)=>{const box=await visible(target);await target.selectOption(value);assert.equal(await target.inputValue(),value);record('select',control,{bounds:box,valueVerified:true});};
  const check=async(target,desired,control)=>{const box=await visible(target);if(await target.isChecked()!==desired)await target.setChecked(desired);assert.equal(await target.isChecked(),desired);record('toggle',control,{bounds:box,checked:desired});};
  const sw=async(scope,key,desired)=>{const target=scope.getByRole('switch',{name:t(key),exact:true});const box=await visible(target);if((await target.getAttribute('aria-checked'))!==String(desired))await target.click();assert.equal(await target.getAttribute('aria-checked'),String(desired));record('switch',key,{bounds:box,checked:desired});};
  const shot=async(name,target)=>{const box=await visible(target);const file=`${name}-${language}-${width}.png`;await page.screenshot({path:join(out,file),animations:'disabled',mask:[page.locator('input[type=password], input[name*=token i], input[name*=secret i], input[name*=apiKey i], #login-apiKey')]});record('screenshot',name,{file,bounds:box});};
  const hide=async(target,control)=>{await target.waitFor({state:'hidden'});record('closed',control);};
  const get=async(path)=>{const response=await fetch(base+path,{headers:{apikey:apiKey}});assert.equal(response.status,200,`GET ${path}`);return response.json();};
  const list=async()=>{const data=await get('/campaigns/');assert(Array.isArray(data.campaigns));return data.campaigns;};
  const templates=async()=>{const data=await get('/settings-template/list');assert(Array.isArray(data));return data;};
  const globe=page.locator('button:has(svg.lucide-languages)');
  const nav=(index)=>page.locator('nav').filter({has:button('Manage campaigns')}).getByRole('button').nth(index);
  const switchLocale=async(next)=>{
    const current=await page.evaluate(()=>localStorage.getItem('i18nextLng'));
    if(current?.startsWith(next)){language=next;return;}
    await click(globe,'Language menu');
    const menuName=next==='he'?'עברית':next==='el'?'Ελληνικά':t('English');
    await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded'}),page.getByRole('menuitem',{name:menuName,exact:true}).click()]);
    language=next;record('select locale',next);
  };
  const languageAndExit=async()=>{
    await click(globe,'Language menu');await shot('language-menu',page.getByRole('menu'));
    await page.keyboard.press('Escape');await hide(page.getByRole('menu'),'language Escape');
    await click(globe,'Language menu');await page.mouse.click(width-2,430);await hide(page.getByRole('menu'),'language outside');
    const opener=page.locator('header').first().getByRole('button',{name:t('Sign out'),exact:true});
    const dialog=page.getByRole('dialog');
    for(const exit of ['Cancel','Escape','Close','outside']){
      await click(opener,'Sign out dialog only');await dialog.waitFor();if(exit==='Cancel')await shot('sign-out-dialog',dialog);
      if(exit==='Escape')await page.keyboard.press('Escape');else if(exit==='outside')await page.mouse.click(1,1);else await click(button(exit,dialog),exit);
      await hide(dialog,'sign-out '+exit);assert(!page.url().includes('/login'));await until(()=>opener.evaluate(el=>document.activeElement===el),'Sign-out opener focus not restored');record('focus restored','Sign out opener');
    }
  };
  page.on('pageerror',error=>errors.push(redact(error.message)));
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),path=url.pathname,method=req.method();
    if(url.origin!==base){blocked.push(url.origin);return route.abort();}
    if(['GET','HEAD','OPTIONS'].includes(method))return route.continue();
    // Only harmless actual fixture lookup/initializer or explicit named disposable writes.
    let body={};try{body=req.postDataJSON()??{};}catch{}
    const lookupInstance=instances.some(instance=>['Contacts','Chats','Messages'].some(kind=>path===`/chat/find${kind}/${encodeURIComponent(instance.name)}`||path===`/chat/find${kind}/${encodeURIComponent(instance.id)}`));
    const initialize=/^\/campaigns\/([^/]+)\/replies\/initialize-outcomes$/.exec(path);
    const auth=method==='POST'&&path==='/verify-creds'&&req.postData()?.trim()==='{}'&&await req.headerValue('apikey')===apiKey;
    const lookup=auth||(method==='POST'&&(lookupInstance||(initialize&&knownCampaigns.has(decodeURIComponent(initialize[1])))));
    const create=method==='POST'&&path==='/campaigns/create'&&body.name===draftName;
    const edit=method==='PATCH'&&ownId&&path===`/campaigns/${ownId}`&&body.name===updatedName;
    const del=method==='DELETE'&&ownId&&path===`/campaigns/${ownId}`;
    const createTemplate=method==='POST'&&path==='/settings-template/create'&&body.name===templateName;
    const editTemplate=method==='POST'&&path==='/settings-template/edit'&&body.templateId===templateId&&body.name===templateName;
    const delTemplate=method==='DELETE'&&path==='/settings-template/delete'&&body.templateId===templateId;
    const instancePath=encodeURIComponent(instances[0].name);
    const assignTemplate=method==='POST'&&path===`/settings-template/assign/${instancePath}`&&body.templateId===templateId&&body.scope==='instance';
    const unassignTemplate=method==='DELETE'&&path===`/settings-template/unassign/${instancePath}`&&body.scope==='instance';
    if(lookup||create||edit||del||createTemplate||editTemplate||delTemplate||assignTemplate||unassignTemplate){if(!lookup)writes.push({method,path});return route.continue();}
    blocked.push(method+' '+path);return route.abort();
  });
  try {
    await page.goto(base+'/manager/login',{waitUntil:'domcontentloaded'});
    // Never screenshot or log credentials.
    await page.locator('#login-serverUrl').fill(base);await page.locator('#login-apiKey').fill(apiKey);await page.locator('button[type=submit]').click();await page.waitForURL(base+'/manager/');record('actual authentication','synthetic account');
    for(const row of await list())knownCampaigns.add(row.id);
    const baseline=(await list()).length,templateBaseline=(await templates()).length;
    try {
    await page.goto(base+'/manager/campaigns',{waitUntil:'domcontentloaded'});
    await switchLocale('en');await click(nav(3),'Create campaign');let draft=region('Campaign creation draft');
    const f=(key,value)=>fill(lab(key,draft),value,key), s=(key,value)=>select(lab(key,draft),value,key), b=key=>click(button(key,draft),key);
    await f('Campaign name',draftName);await f('Daily cap per number',12);await f('Cross-campaign cooldown (days)',7);await f('Opt-out pause threshold (%)',25);
    await f('Start date','2027-01-05');await f('End date','2027-01-04');assert(await button('Save campaign',draft).isDisabled());record('negative validation','invalid schedule');await f('End date','2027-01-15');await s('Start hour','10');await s('End hour','20');
    const parent=await list();if(parent.length){await s('Follow-up to campaign (optional)',parent[0].id);await s('Follow-up to campaign (optional)','');}
    await f('Message template','Hello ');const picker=region('Campaign variables');
    await fill(lab('Variable name',picker),'handoff_name','custom variable name');await fill(lab('Default value',picker),'Friend','custom default');await click(button('Insert variable',picker),'Insert custom variable');assert((await lab('Message template',draft).inputValue()).includes('{{handoff_name}}'));
    await select(lab('Variable source',picker),'field:sender.name','server variable');assert(await lab('Default value',picker).isDisabled());record('negative validation','server variable cannot have forged default');await click(button('Insert variable',picker),'Insert authoritative variable');
    await click(picker.locator('summary').filter({hasText:t('Advanced')}),'Advanced variable catalog');await click(picker.getByRole('button',{name:/Last wrote to us/}),'Last inbound date variable');assert(await lab('Default value',picker).isDisabled());await shot('create-advanced-catalog',picker);await click(button('Insert variable',picker),'Insert last inbound date');
    const template=lab('Message template',draft);await fill(template,(await template.inputValue())+' https://example.invalid/synthetic','Append plain URL in draft');
    const enLine=fieldLabel(t('Opt-out line')+' (en)',draft);await enLine.waitFor();await until(async()=>!!(await enLine.inputValue()),'Bundled default opt-out line missing');
    await fill(enLine,'Reply STOP, {{handoff_name}}.','en opt-out line');
    const preview=page.getByRole('complementary',{name:t('Message preview'),exact:true});await until(async()=>(await preview.innerText()).includes('Reply STOP, Friend.'),'Actual custom opt-out preview');await shot('create-message-preview',preview);
    const link=fieldLabel(t('Request link preview')+' (en)',draft);await check(link,false,'disable plain link preview');await check(link,true,'enable plain link preview');
    await f('Button ID','temp');await f('Button label','Temporary action');await b('Add button');assert(await link.isDisabled());record('constraint','buttons disable link card');await f('Button ID','temp');await f('Button label','Duplicate');assert(await button('Add button',draft).isDisabled());await click(draft.getByRole('button',{name:t('Remove button ')+'temp',exact:true}),'Remove optional test button');await f('Button ID','');await f('Button label','');assert(await link.isEnabled());await check(link,true,'Restore explicit link preview after button removal');
    for(const [code,text] of [['fr','Temporary'],['he','שלום https://example.invalid/synthetic'],['el','Γεια σας https://example.invalid/synthetic']]){
      await f('Add language code',code);await b('Add language');await f('Message template',text);
      if(code==='fr'){await click(draft.getByRole('button',{name:t('Remove language')+' fr',exact:true}),'Remove language');continue;}
      const localeLink=fieldLabel(t('Request link preview')+` (${code})`,draft);
      await check(localeLink,false,'Explicit disable language-specific link preview');
      if(code==='el')await check(localeLink,true,'Explicit enable Greek language-specific link preview');
      await fill(fieldLabel(t('Opt-out keywords')+` (${code})`,draft),code==='he'?'הסר':'παύση','language-specific opt-out keyword');
    }
    await s('Fallback language','en');await s('Template language','en');await f('Hourly cap (optional)',3);await f('Warm-up start (UTC, optional)','2026-12-29T12:00');await f('Warm-up daily caps, comma-separated','5, 10, 12');
    const distribution=draft.getByRole('group',{name:t('Distribution rules')});await select(lab('Language matching',distribution),'mandatory','require language match');await select(lab('Region matching',distribution),'prefer','prefer region match');await fill(lab('Recipient language',distribution),'he','recipient language rule');assert(await button('Save campaign',draft).isDisabled());await fill(lab('Sender language',distribution),'he','sender language rule');await fill(lab('Recipient region',distribution),'+30','recipient region rule');await fill(lab('Sender region',distribution),'+30','sender region rule');
    await check(lab('Existing contacts and chats',draft),true,'contacts source');await s('Combine sources','AND');await s('Combine sources','OR');await s('Combine sources','AND');
    await page.reload({waitUntil:'domcontentloaded'});await click(nav(3),'restore creation draft after reload');assert.equal(await lab('Campaign name',draft).inputValue(),draftName);record('actual reload','unsaved campaign draft retained');

    for(const lang of languages){await switchLocale(lang);await click(nav(3),'Create campaign');draft=region('Campaign creation draft');
      for(const size of widths){width=size;await page.setViewportSize({width,height:900});await languageAndExit();
        await click(nav(0),'Manage navigation without writing draft');await click(nav(3),'Return to creation');assert.equal(await lab('Campaign name',draft).inputValue(),draftName);assert.equal(await page.locator('section[dir]').first().getAttribute('dir'),lang==='he'?'rtl':'ltr');
        await select(lab('Template language',draft),lang,'Select populated template language');await shot('creation-schedule',lab('Start date',draft));await shot('creation-template',lab('Message template',draft));await shot('creation-preview',page.getByRole('complementary',{name:t('Message preview'),exact:true}));
        const opt=fieldLabel(t('Opt-out line')+` (${lang})`,draft);await until(async()=>!!(await opt.inputValue()),'Missing actual locale opt-out');await shot('creation-opt-out',opt);
        await shot('creation-link-preview',fieldLabel(t('Request link preview')+` (${lang})`,draft));await shot('creation-buttons',lab('Button ID',draft));
        const vars=region('Campaign variables');await click(vars.locator('summary').filter({hasText:t('Advanced')}),'Open Advanced variables');await shot('creation-variable-picker',vars);await click(vars.locator('summary').filter({hasText:t('Advanced')}),'Close Advanced variables');
        await shot('creation-limits',lab('Hourly cap (optional)',draft));await shot('creation-distribution',lab('Language matching',draft));await shot('creation-audience',lab('Combine sources',draft));await shot('creation-safety',lab('Cross-campaign cooldown (days)',draft));await shot('creation-save',button('Save campaign',draft));assert.equal(await button('Save campaign',draft).isEnabled(),true);
      }
    }
    assert.equal((await list()).length,baseline);record('readback','nine creation/review matrices caused zero campaign writes');
    await switchLocale('en');await click(nav(3),'Create campaign');draft=region('Campaign creation draft');
    const createdPromise=page.waitForResponse(response=>response.url()===base+'/campaigns/create'&&response.request().method()==='POST');await click(button('Save campaign',draft),'Save synthetic campaign');const created=await createdPromise;assert.equal(created.status(),201);ownId=(await created.json()).id;assert(ownId);knownCampaigns.add(ownId);await page.getByText('Campaign saved and templates verified:',{exact:false}).waitFor();await shot('creation-save-confirmation',page.getByText('Campaign saved and templates verified:',{exact:false}));
    let def=await get('/campaigns/'+encodeURIComponent(ownId));assert.equal(def.name,draftName);assert.equal(def.defaultDailyCap,12);assert.equal(def.hourlyCap,3);assert.equal(def.optOutPausePercent,25);assert.equal(def.templates.en.linkPreview,true);assert.equal(def.templates.he.linkPreview,false);assert.equal(def.templates.el.linkPreview,true);assert.equal(def.variableDefaults.handoff_name,'Friend');assert.equal(def.optOutLines.en,'Reply STOP, {{handoff_name}}.');assert.equal((await list()).find(row=>row.id===ownId).state,'draft');const rows=await prisma.$queryRawUnsafe("SELECT payload FROM campaigns.definitions WHERE id=$1",ownId);assert.equal(rows.length,1);assert.equal(rows[0].payload.name,draftName);assert.equal(rows[0].payload.lifecycle??'draft','draft');record('readback','actual saved multilingual draft and explicit link-preview/caps/opt-out');

    for(const lang of languages){await switchLocale(lang);await click(nav(0),'Manage campaigns');const manage=region('Manage campaigns');await select(lab('Campaign',manage),ownId,'Select saved draft');
      for(const size of widths){width=size;await page.setViewportSize({width,height:900});await shot('manage-saved-draft',button('Edit draft',manage));await click(button('Delete draft',manage),'Open delete confirmation');await shot('manage-delete-confirmation',button('Cancel',manage));await click(button('Cancel',manage),'Cancel deletion');await click(button('Edit draft',manage),'Open draft editor');
        await shot('edit-schedule',lab('Start date',manage));await shot('edit-name',lab('Campaign name',manage));await shot('edit-variables',lab('New variable name',manage));await shot('edit-inbound',lab('Enable inbound trigger',manage));await click(manage.getByText(t('Advanced campaign settings'),{exact:true}),'Expand advanced JSON');const technical=manage.locator('textarea[dir=ltr]');const routingIndex=await technical.evaluateAll(nodes=>nodes.findIndex(n=>n.value.includes('dimension')&&n.value.includes('recipientValue')));assert(routingIndex>=0,'Persisted routing rule textarea unavailable');await shot('edit-routing',technical.nth(routingIndex));await shot('edit-webhook',lab('Action',manage));await shot('edit-cancel-save',button('Cancel edit',manage));await click(button('Cancel edit',manage),'Cancel edit');
      }
    }
    assert.equal((await get('/campaigns/'+ownId)).name,draftName);assert.equal((await list()).length,baseline+1);record('readback','cancel edit/delete at nine cells preserved saved draft');
    await switchLocale('en');await click(nav(0),'Manage campaigns');const manage=region('Manage campaigns');await select(lab('Campaign',manage),ownId,'Select own saved draft');await click(button('Edit draft',manage),'Edit draft');await fill(lab('Campaign name',manage),updatedName,'Rename own draft');await check(lab('Enable inbound trigger',manage),true,'Enable draft-only inbound trigger');
    await select(lab('Message',manage),'different','Different inbound text');await fill(fieldLabel('Inbound message (en)',manage),'Thanks for writing','Inbound template');await fill(lab('Delay',manage),5,'Inbound delay');await select(lab('Unit',manage),'1','Minutes');await shot('edit-inbound-configured',lab('Delay',manage));await click(button('Save changes',manage),'Save synthetic draft edit');await until(async()=>(await get('/campaigns/'+ownId)).name===updatedName,'Actual draft edit not persisted');def=await get('/campaigns/'+ownId);assert.equal(def.inboundTrigger.delayMinutes,5);assert.equal(def.inboundTrigger.templates.en.text,'Thanks for writing');record('readback','actual inbound settings persisted only on draft');

    } catch(error) {
      sectionErrors.push({section:'campaign-editor',message:redact(error.message),stack:redact(error.stack??'')});
      record('section failed','Campaign creation/manage', { message:redact(error.message) });
    }

    // Independent actual settings/assignment journey, even when a campaign locator fails.
    // Both branches still fail the combined gate if any assertion fails. Never reuse
    // the campaign form state or unverified identifiers to clean up settings.
    try {
    await page.goto(base+'/manager/settings-templates',{waitUntil:'domcontentloaded'});

    for(const lang of languages){await switchLocale(lang);for(const size of widths){width=size;await page.setViewportSize({width,height:900});const opener=button('New template'),dialog=page.getByRole('dialog');
      for(const exit of ['Escape','Close','outside','Cancel']){
        await click(opener,'Open new safety settings');await dialog.waitFor();assert.equal(await dialog.getAttribute('dir'),lang==='he'?'rtl':'ltr');
        if(exit==='Cancel'){
          await shot('safety-template-header',lab('Template name',dialog));await shot('safety-current-waits',dialog.getByText(t('Current template waits'),{exact:true}));
          await sw(dialog,'Configure campaign number policy',true);await sw(dialog,'Allow campaigns to use this number',true);await shot('safety-number-protections',lab('Warm-up daily caps',dialog));
          await shot('safety-rates',dialog.locator('input[name=instancePerHour]'));await shot('safety-outreach',dialog.locator('input[name=newOrDormantRecipientsPerDay]'));
          await sw(dialog,'Enable quiet hours',true);await shot('safety-quiet-hours',dialog.locator('input[name=quietHoursTimeZone]'));
          await click(dialog.locator('summary').filter({hasText:t('Advanced: edit blocked recipient IDs')}),'Open blocked recipient editor');await shot('safety-blocked-technical',dialog.locator('textarea[name=suppressedRecipients]'));
          await click(dialog.locator('summary').filter({hasText:t('Advanced: edit allowed recipient IDs')}),'Open allowed recipient editor');await shot('safety-allowed-technical',dialog.locator('textarea[name=allowedRecipients]'));
          await shot('safety-duplicate-failure',dialog.locator('input[name=failurePauseThreshold]'));await shot('safety-footer',button('Cancel',dialog));
        }
        if(exit==='Escape')await page.keyboard.press('Escape');else if(exit==='outside')await page.mouse.click(1,1);else await click(button(exit,dialog),exit);
        await hide(dialog,'Safety settings '+exit);await until(()=>opener.evaluate(el=>document.activeElement===el),'New template opener focus not restored');record('focus restored','New template opener');
      }
    }}
    assert.equal((await templates()).length,templateBaseline);record('readback','all nine safety dialog exits caused zero template writes');
    await switchLocale('en');width=1280;await page.setViewportSize({width,height:900});await click(button('New template'),'Create fixture safety template');const dialog=page.getByRole('dialog');await dialog.waitFor();
    const input=name=>dialog.locator(`input[name="${name}"]`);await fill(input('name'),templateName,'Template name');await select(lab('Find recipients and cache methods in an instance',dialog),instances[0].id,'Closed fixture lookup source');
    for(const [name,value] of Object.entries({localReadTtlSeconds:321,typingMinMs:1200,typingMaxMs:40001,typingCharactersPerSecond:12,typingJitterPercent:10,instancePerMinute:4,instancePerHour:7,instancePerDay:15,recipientPerMinute:2,recipientPerDay:4,minimumIntervalMs:900,newOrDormantRecipientsPerDay:5,dormantAfterDays:10,duplicateWindowSeconds:60,duplicateSimilarityThresholdPercent:90,failurePauseThreshold:3,failurePauseSeconds:150,auditRetentionDays:30}))await fill(input(name),value,name);
    await click(button('Save template',dialog),'Invalid 40001ms rejection');await dialog.waitFor();assert.equal((await templates()).length,templateBaseline);record('negative validation','40001ms rejected before save');await fill(input('typingMaxMs'),40000,'40 second bound');
    await sw(dialog,'Calculate typing duration for photo and video captions too',true);await sw(dialog,'Configure campaign number policy',true);await sw(dialog,'Allow campaigns to use this number',true);await sw(dialog,'Limit messages to new or inactive contacts',true);
    await fill(input('campaignDailyCap'),10,'Number hard cold-opening cap');await fill(input('optOutPausePercent'),25,'Number threshold');await fill(lab('Warm-up start (UTC)',dialog),'2026-12-29T12:00','UTC warm-up start');await fill(input('warmupCaps'),'5, 10, 12','Warm-up daily caps');
    await sw(dialog,'Enable quiet hours',true);await fill(input('quietHoursStart'),'22:00','Quiet start');await fill(input('quietHoursEnd'),'08:00','Quiet end');await fill(input('quietHoursTimeZone'),'Europe/Athens','IANA timezone');await sw(dialog,'Block duplicate or similar text',true);await sw(dialog,'Pause after consecutive failures',true);await sw(dialog,'Require an allowed recipient',false);
    await shot('safety-configured-waits',dialog.getByText('Current template waits',{exact:true}));await click(button('Save template',dialog),'Save actual synthetic safety template');await hide(dialog,'saved template');let saved=(await templates()).find(row=>row.name===templateName);assert(saved);templateId=saved.id;assert.equal(saved.settings.automationSafety.typing.maxMs,40000);assert.equal(saved.settings.automationSafety.rateLimit.instancePerHour,7);assert.equal(saved.settings.automationSafety.rateLimit.minimumIntervalMs,900);assert.equal(saved.settings.campaigns.dailyCap,10);assert.deepEqual(saved.settings.campaigns.warmup.dailyCaps,[5,10,12]);record('readback','actual number-level settings persisted, no master bypass');
    const card=()=>page.locator('article').filter({has:page.getByRole('heading',{name:templateName,exact:true})});
    for(const lang of languages){await switchLocale(lang);for(const size of widths){width=size;await page.setViewportSize({width,height:900});await shot('saved-template-card',card());const opener=button('Edit',card());for(const exit of ['Escape','Close','outside','Cancel']){await click(opener,'Open existing synthetic template');await dialog.waitFor();assert.equal(await input('typingMaxMs').inputValue(),'40000');if(exit==='Cancel')await shot('edit-safety-existing',input('typingMaxMs'));if(exit==='Escape')await page.keyboard.press('Escape');else if(exit==='outside')await page.mouse.click(1,1);else await click(button(exit,dialog),exit);await hide(dialog,'Edit template '+exit);await until(()=>opener.evaluate(el=>document.activeElement===el),'Edit template opener focus not restored');record('focus restored','Edit template opener');}}}
    await switchLocale('en');await page.setViewportSize({width:1280,height:900});width=1280;
    page.once('dialog',d=>d.dismiss());await click(button('Duplicate',card()),'Duplicate prompt cancel');page.once('dialog',d=>d.dismiss());await click(button('Delete',card()),'Delete confirmation cancel');assert((await templates()).some(row=>row.id===templateId));record('readback','duplicate/delete cancellation did not write');
    // Actual number-specific assignment to the closed owner fixture; remove only this binding.
    const instance=instances[0],bindingPath='/settings-template/bindings/'+encodeURIComponent(instance.name);
    // Existing assignment harness uses the exact visible EN controls.
    await page.goto(base+'/manager/instance/'+encodeURIComponent(instance.id)+'/settings',{waitUntil:'domcontentloaded'});
    await page.getByRole('heading',{name:'Settings template assignments'}).waitFor();
    const beforeBindings=await get(bindingPath);assert.deepEqual(beforeBindings,[],'Editor fixture must have no prior assignments');
    await select(page.getByRole('combobox',{name:'Settings template',exact:true}),templateId,'Choose disposable settings template');
    await select(page.getByRole('combobox',{name:'Assignment scope',exact:true}),'instance','Instance default scope');
    await click(page.getByRole('button',{name:'Assign template',exact:true}),'Assign to closed synthetic number only');
    const binding=page.locator('strong').filter({hasText:templateName}).locator('xpath=..').filter({hasText:'· instance'}).locator('xpath=..');
    await binding.getByRole('button',{name:'Unassign',exact:true}).waitFor();await shot('actual-settings-assignment',binding);
    const bindingRows=await get(bindingPath);assert.equal(bindingRows.length,1);assert.equal(bindingRows[0].templateId,templateId);assert.equal(bindingRows[0].scope,'instance');
    await click(binding.getByRole('button',{name:'Unassign',exact:true}),'Unassign exact synthetic binding');await binding.waitFor({state:'hidden'});assert.deepEqual(await get(bindingPath),[]);record('readback','actual isolated number assignment persisted then removed');
    await page.goto(base+'/manager/settings-templates',{waitUntil:'domcontentloaded'});await card().waitFor();
    // Delete only the explicitly created disposable template, to leave existing gate fixtures untouched.
    page.once('dialog',d=>d.accept());await click(button('Delete',card()),'Delete own disposable template');await card().waitFor({state:'hidden'});assert.equal((await templates()).length,templateBaseline);
    } catch(error) {
      sectionErrors.push({section:'settings-and-assignment',message:redact(error.message),stack:redact(error.stack??'')});
      record('section failed','Settings and assignment',{message:redact(error.message)});
    }
    // Cleanup is intentionally constrained to the exact own draft ID and a verified
    // current draft name/state. An unconfirmed write is never guessed or retried.
    if(ownId){
      try {
        const savedRow=(await list()).find(row=>row.id===ownId);
        assert(savedRow&&[draftName,updatedName].includes(savedRow.name)&&savedRow.state==='draft','Cannot verify exact disposable draft for cleanup');
        await page.goto(base+'/manager/campaigns',{waitUntil:'domcontentloaded'});await switchLocale('en');
        await click(nav(0),'Manage draft cleanup');const cleanup=region('Manage campaigns');await select(lab('Campaign',cleanup),ownId,'Select own draft to clean');await click(button('Delete draft',cleanup),'Open own draft delete');await click(button('Confirm delete',cleanup),'Delete own disposable draft only');await until(async()=>!(await list()).some(row=>row.id===ownId),'Own draft not deleted');assert.equal((await list()).length,baseline);record('readback','only own fixture draft removed');
      } catch(error) {sectionErrors.push({section:'verified-draft-cleanup',message:redact(error.message),stack:redact(error.stack??'')});record('section failed','Verified own-draft cleanup',{message:redact(error.message)});}
    } else record('cleanup skipped','No verified campaign ID; disposable DB teardown only');
    assert.equal(sectionErrors.length,0,'One or more actual editor sections failed; see redacted editor/actions.json');
    assert.deepEqual(blocked.filter(x=>!x.startsWith('http')),[],'Unexpected browser mutation blocked');assert.deepEqual(errors,[],'Actual browser page exceptions');
    console.log('MANAGER_EDITOR_BROWSER_GATE_OK '+JSON.stringify({actions:ledger.length,screenshots:ledger.filter(a=>a.file).length,writes:writes.length,locales:languages,widths,actualPackagedUI:true,noProvider:true,ownerAcceptance:false}));
  } catch(error){errors.push(redact(error.stack??error));throw new Error(redact(error.message));}
  finally{saveLedger();await browser.close();}
}
