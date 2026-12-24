import type { ResultsApi, Stats, Totals } from './results-api';

const percent = (n: number, total: number) => total ? (100*n/total).toFixed(1)+'%' : '0.0%';
const metrics: {key:keyof Totals; label:string; rate?:boolean}[] = [
  {key:'recipients',label:'Recipients'}, {key:'sent',label:'Sent'}, {key:'failed',label:'Failed'},
  {key:'replied',label:'Replied',rate:true}, {key:'optedOut',label:'Opt-outs',rate:true},
  {key:'successes',label:'Successes',rate:true},
];

export function mountStatistics(root: HTMLElement, api: ResultsApi, campaigns: readonly {id:string;name:string}[]): () => void {
  let selected = campaigns[0]?.id ?? '', data: Stats|undefined, loading = false, error = '', exporting = false, disposed = false, serial = 0;
  function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = ''): HTMLElementTagNameMap[K] {
    const node=document.createElement(tag);node.textContent=text;return node;
  }
  function button(text: string, label: string, action:()=>void) {
    const node=el('button',text);node.type='button';node.title=label;node.setAttribute('aria-label',label);node.onclick=action;return node;
  }
  function table(title: string, groups: Stats['bySender']) {
    const section=el('section');section.append(el('h3',title));
    const wrap=el('div');wrap.className='campaign-table-scroll';
    const t=el('table'), head=el('tr');head.append(el('th','Group'));
    for(const m of metrics)head.append(el('th',m.label));
    const thead=el('thead');thead.append(head);t.append(thead);
    const tbody=el('tbody');
    for(const group of groups){
      const tr=el('tr');const label=el('th',group.label);label.scope='row';tr.append(label);
      for(const m of metrics)tr.append(el('td',String(group.totals[m.key])));
      tbody.append(tr);
    }
    t.append(tbody);wrap.append(t);section.append(wrap);return section;
  }
  function render() {
    if(disposed)return;
    root.replaceChildren();root.className='campaign-statistics';
    root.append(el('h2','Campaign statistics'));
    const controls=el('div');controls.className='campaign-results-controls';
    const picker=el('select');picker.setAttribute('aria-label','Statistics campaign');
    for(const campaign of campaigns){const option=el('option',campaign.name);option.value=campaign.id;picker.append(option);}
    picker.value=selected;picker.onchange=()=>{selected=picker.value;void refresh();};controls.append(picker);
    for(const format of ['csv','json'] as const){
      const download=button('↓ '+format.toUpperCase(),'Export '+format.toUpperCase(),()=>void exportResults(format));
      download.disabled=!selected||loading||exporting||!data;controls.append(download);
    }
    root.append(controls);root.setAttribute('aria-busy',String(loading));
    if(error){const alert=el('p',error);alert.setAttribute('role','alert');root.append(alert,button('↻','Retry statistics',()=>void refresh()));}
    if(loading||!selected||(!data&&!error)||data?.totals.recipients===0){
      const state=el('p',loading?'Loading statistics…':!selected?'No campaigns available.':'No campaign results yet.');
      state.setAttribute('role','status');root.append(state);
    }
    if(!data)return;
    const cards=el('div');cards.className='campaign-metrics';
    for(const m of metrics){
      const card=el('div');card.append(el('small',m.label),el('strong',String(data.totals[m.key])));
      if(m.rate)card.append(el('small',percent(data.totals[m.key],data.totals.recipients)+' of recipients'));
      cards.append(card);
    }
    root.append(cards);
    const outcomes=el('section');outcomes.append(el('h3','Outcomes by status'));
    for(const entry of data.byStatus){
      const row=el('div');row.className='campaign-status-stat';
      const label=el('span',entry.status.name);label.style.borderInlineStart='4px solid '+entry.status.color;label.style.paddingInlineStart='6px';
      const bar=el('progress');bar.max=100;bar.value=entry.rate;bar.style.accentColor=entry.status.color;bar.setAttribute('aria-label',entry.status.name+' rate');
      row.append(label,bar,el('span',entry.count+' · '+entry.rate.toFixed(1)+'%'));outcomes.append(row);
    }
    root.append(outcomes,table('By sending number',data.bySender),table('By language',data.byLanguage));
    const timeline=el('section');timeline.append(el('h3','Activity over time'));
    const series=[['sent','Sends'],['replied','Replies'],['optedOut','Opt-outs'],['successes','Successes']] as const;
    const max=Math.max(1,...data.timeline.flatMap(day=>series.map(([key])=>day[key])));
    for(const day of data.timeline){
      const bucket=el('div');bucket.className='campaign-timeline';bucket.append(el('strong',day.day));
      for(const [key,label] of series){
        const line=el('div');const bar=el('progress');bar.max=max;bar.value=day[key];bar.setAttribute('aria-label',label+' '+day.day);
        line.append(el('span',label),bar,el('span',String(day[key])));bucket.append(line);
      }
      timeline.append(bucket);
    }
    if(!data.timeline.length)timeline.append(el('p','No activity yet.'));
    root.append(timeline);
  }
  async function refresh(){
    const token=++serial;data=undefined;error='';loading=!!selected;render();
    if(!selected)return;
    try{const result=await api.stats(selected);if(token===serial)data=result;}
    catch{if(token===serial)error='Could not load campaign statistics.';}
    finally{if(token===serial){loading=false;render();}}
  }
  async function exportResults(format:'csv'|'json'){
    if(exporting||!selected)return;
    const id=selected;exporting=true;error='';render();
    try{
      const blob=await api.export(id,format);
      const url=URL.createObjectURL(blob);
      const a=el('a');a.href=url;a.download='campaign-'+id.replace(/[^a-zA-Z0-9_-]/g,'_')+'.'+format;a.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
    }catch{error='Could not export campaign results. Try again.';}
    finally{exporting=false;render();}
  }
  void refresh();
  return ()=>{disposed=true;serial++;root.replaceChildren();};
}
