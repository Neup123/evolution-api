import type { BoardApi, Conversation } from './api';
import type { ResultsApi, ResultRow, OutcomeStatus } from './results-api';

export type Filters = { campaign: string; sender: string; language: string; waiting: boolean; unread: boolean };
export const emptyFilters = (): Filters => ({campaign:'',sender:'',language:'',waiting:false,unread:false});
// The waiting interval starts with the first inbound message after the last outbound reply.
function waitingSince(row: Conversation): number {
  let since = Infinity;
  for (const message of row.messages) {
    if (message.direction === 'outbound') since = Infinity;
    else {
      const time = Date.parse(message.createdAt);
      if (Number.isFinite(time)) since = Math.min(since, time);
    }
  }
  return since;
}
export function filterRows(rows: Conversation[], f: Filters): Conversation[] {
  const visible = rows.filter(r => (!f.campaign || r.campaignId === f.campaign) &&
    (!f.sender || r.instanceId === f.sender) && (!f.language || r.language === f.language) &&
    (!f.waiting || r.waiting) && (!f.unread || r.unread > 0));
  return f.waiting ? visible.sort((a,b) => waitingSince(a) - waitingSince(b) || threadKey(a).localeCompare(threadKey(b))) : visible;
}
export function threadKey(r: Conversation): string {
  return JSON.stringify([r.campaignId,r.phone,r.instanceId]);
}
export function mountReplyBoard(root: HTMLElement, api: BoardApi, outcomes?: ResultsApi): () => void {
  let rows: Conversation[] = [], selected = '', busy = false, disposed = false;
  let error = '', loading = true;
  const filters = emptyFilters();
  // Drafts belong to the full conversation identity, not the currently visible pane.
  const drafts = new Map<string, string>();
  const outcomeData = new Map<string, {statuses: readonly OutcomeStatus[]; rows: ResultRow[]}>();
  const outcomeEdits = new Map<string, {statusId: string; note: string}>();
  let outcomeError = '', outcomeBusy = false;
  function outcomeFor(row: Conversation) {
    const data = outcomeData.get(row.campaignId);
    const result = data?.rows.find(r=>r.phone===row.phone);
    return {data,result,status:data?.statuses.find(s=>s.id===result?.outcomeStatusId)};
  }
  function statusLabel(status: OutcomeStatus) {
    const label=el('small',status.name,'campaign-outcome-label');
    label.style.borderInlineStart='4px solid '+status.color;
    label.style.paddingInlineStart='6px';
    return label;
  }
  const live = document.createElement('p');
  live.setAttribute('role','status'); live.setAttribute('aria-live','polite');
  live.setAttribute('aria-atomic','true');
  live.style.cssText='position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap';
  let focusAfterRender = '';
  const mobile = () => window.matchMedia('(max-width:700px)').matches;
  function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', cls = ''): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag); node.textContent = text; node.className = cls; return node;
  }
  function button(text: string, label: string, click: () => void): HTMLButtonElement {
    const b = el('button',text); b.type='button'; b.title=label; b.setAttribute('aria-label',label); b.onclick=click; return b;
  }
  function render() {
    if (disposed) return;
    const previous = document.activeElement as HTMLElement | null;
    const focusKey = focusAfterRender || (previous && root.contains(previous) ? previous.dataset.focusKey : '') || '';
    focusAfterRender='';
    const restoreFocus = () => {
      if(!focusKey) return;
      const target = Array.from(root.querySelectorAll<HTMLElement>('[data-focus-key]')).find(n=>n.dataset.focusKey===focusKey && n.getClientRects().length && !n.hasAttribute('disabled'));
      (target ?? root.querySelector<HTMLElement>('.campaign-list select') ?? root.querySelector<HTMLElement>('header'))?.focus();
    };
    // Keep the live region mounted across renders so assistive technology announces changes.
    for(const child of Array.from(root.children)) if(child!==live) child.remove();
    if(!live.parentElement) root.append(live);
    root.className='campaign-board';
    const list = el('section','','campaign-list');
    const chat = el('section','','campaign-chat');
    list.setAttribute('aria-label','Campaign conversations');
    list.setAttribute('aria-busy',String(loading));
    chat.setAttribute('aria-label','Selected conversation');
    const toolbar = el('div','','campaign-filters');
    const title = el('h2','Campaign replies');
    list.append(title,toolbar);
    function dropdown(label: string, key: 'campaign'|'sender'|'language', values: [string,string][]) {
      const s = el('select'); s.setAttribute('aria-label',label); s.dataset.focusKey='filter-'+key;
      for(const [id,name] of [['','All '+label.toLowerCase()],...new Map(values)]){
        const o=el('option',name); o.value=id; s.append(o);
      }
      s.value=filters[key]; s.onchange=()=>{filters[key]=s.value; render();}; toolbar.append(s);
    }
    dropdown('Campaigns','campaign',rows.map(r=>[r.campaignId,r.campaignName]));
    dropdown('Sending numbers','sender',rows.map(r=>[r.instanceId,r.senderLabel]));
    dropdown('Languages','language',rows.map(r=>[r.language,r.language]));
    for(const [key,label] of [['waiting','Waiting for reply'],['unread','Unread']] as const){
      const l=el('label',label), c=el('input'); c.type='checkbox'; c.checked=filters[key]; c.dataset.focusKey='filter-'+key;
      c.onchange=()=>{filters[key]=c.checked;render();}; l.prepend(c);toolbar.append(l);
    }
    const visible=filterRows(rows,filters);
    const active=visible.find(r=>threadKey(r)===selected);
    if(!active) selected='';
    root.dataset.open=String(!!active);
    const status = loading ? 'Loading conversations…' : error ? error : !rows.length ? 'No campaign conversations yet. Campaign recipients will appear here.' : !visible.length ? 'No matching conversations. Change or clear the filters.' : visible.length+' conversations';
    if(live.textContent!==status) live.textContent=status;
    if(loading || (!error && !visible.length)) list.append(el('p',status));
    if(!loading && !error && rows.length && !visible.length) {
      const clear=button('Clear filters','Clear filters',()=>{Object.assign(filters,emptyFilters());focusAfterRender='filter-campaign';render();});
      clear.dataset.focusKey='clear'; list.append(clear);
    }
    for(const row of visible){
      const b=button('',row.phone+' · '+row.senderLabel,()=>{selected=threadKey(row);focusAfterRender=mobile()?'chat-header':'thread-'+selected;render();});
      b.dataset.focusKey='thread-'+threadKey(row);
      b.onkeydown=e=>{
        const buttons=Array.from(list.querySelectorAll<HTMLButtonElement>('.campaign-thread'));
        const index=buttons.indexOf(b);
        const next=e.key==='ArrowDown'?Math.min(index+1,buttons.length-1):e.key==='ArrowUp'?Math.max(index-1,0):e.key==='Home'?0:e.key==='End'?buttons.length-1:-1;
        if(next>=0){e.preventDefault();buttons[next]?.focus();}
      };
      b.className='campaign-thread'; b.setAttribute('aria-pressed',String(threadKey(row)===selected));
      const phone=el('strong',row.phone);phone.dir='ltr';phone.style.unicodeBidi='isolate';
      b.append(phone,el('small',row.campaignName+' · '+row.senderLabel+' · '+row.language),
        el('span',row.messages.at(-1)?.text??''),el('small',[row.unread?row.unread+' unread':'',row.waiting?'Waiting':'',row.optedOut?'Opted out':''].filter(Boolean).join(' · ')));
      const outcome=outcomeFor(row);
      if(outcome.status)b.append(statusLabel(outcome.status));
      list.append(b);
    }
    if(error){const alert=el('p',error);alert.setAttribute('role','alert');const retry=button('↻','Retry loading',()=>void refresh());retry.dataset.focusKey='retry';list.append(alert,retry);}
    root.append(list,chat);
    if(!active){chat.append(el('p',loading?'Loading conversations…':error?'Conversations unavailable. Retry loading from the list.':!rows.length?'No conversations to display.':!visible.length?'No matching conversations.':'Choose a conversation to reply.'));restoreFocus();return;}
    const header=el('header');header.tabIndex=-1;header.dataset.focusKey='chat-header';
    const back=()=>{focusAfterRender='thread-'+selected;selected='';render();};
    const backButton=button('Back','Back to conversations',back);backButton.dataset.focusKey='back';
    chat.onkeydown=e=>{if(e.key==='Escape' && !e.isComposing){e.preventDefault();back();}};
    const phone=el('strong',active.phone);phone.dir='ltr';phone.style.unicodeBidi='isolate';
    header.append(backButton,phone,el('small','From '+active.senderLabel+' · '+active.campaignName));chat.append(header);
    if(outcomes){
      const current=outcomeFor(active);
      if(current.status)header.append(statusLabel(current.status));
      const section=el('section','','campaign-outcome');
      section.setAttribute('aria-label','Conversation outcome');
      if(outcomeError){
        const warning=el('p',outcomeError);warning.setAttribute('role','alert');section.append(warning,button('↻','Retry loading outcomes',()=>void refresh()));
      }
      if(!current.data){
        const state=el('p',loading?'Loading outcomes…':'Outcome statuses unavailable.');state.setAttribute('role','status');section.append(state);
      }else if(!current.data.statuses.length||!current.result){
        section.append(el('p','No outcome available for this recipient.'));
      }else{
        const outcomeKey=threadKey(active);
        const edit=outcomeEdits.get(outcomeKey)??{statusId:current.result.outcomeStatusId,note:current.result.note??''};
        const picker=el('select');picker.setAttribute('aria-label','Outcome status');picker.dataset.focusKey='outcome-status';
        for(const status of current.data.statuses){
          const option=el('option',status.name);option.value=status.id;option.style.color=status.color;picker.append(option);
        }
        picker.value=edit.statusId;picker.disabled=outcomeBusy;
        const note=el('input');note.setAttribute('aria-label','Outcome note');note.placeholder='Optional note';note.value=edit.note;note.disabled=outcomeBusy;
        const save=button('✓','Save outcome',()=>void mark());save.disabled=outcomeBusy||!picker.value;
        function update(){outcomeEdits.set(outcomeKey,{statusId:picker.value,note:note.value});save.disabled=outcomeBusy||!picker.value;}
        picker.onchange=update;note.oninput=update;
        async function mark(){
          if(!active||!outcomes||outcomeBusy||!picker.value)return;
          update();outcomeBusy=true;outcomeError='';render();
          try{
            const saved=await outcomes.outcome(active.campaignId,active.phone,picker.value,note.value);
            const data=outcomeData.get(active.campaignId);
            if(data)data.rows=data.rows.map(r=>r.phone===saved.phone?saved:r);
            outcomeEdits.delete(outcomeKey);
          }catch{outcomeError='Could not save outcome. Try again.';}
          finally{outcomeBusy=false;render();}
        }
        section.append(picker,note,save);
        if(current.result.markedBy||current.result.markedAt)section.append(el('small',[current.result.markedBy,current.result.markedAt].filter(Boolean).join(' · ')));
      }
      chat.append(section);
    }
    const messages=el('div','','campaign-messages'); messages.setAttribute('role','log');
    for(const m of active.messages){
      const bubble=el('div','','campaign-message '+m.direction);const body=el('span',m.text);body.dir='auto';const time=el('small',new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeStyle:'short'}).format(new Date(m.createdAt)));time.dir='ltr';time.style.unicodeBidi='isolate';bubble.append(body,time);messages.append(bubble);
    }
    chat.append(messages);
    if(error){const alert=el('p',error);alert.setAttribute('role','alert');chat.append(alert);}
    if(active.optedOut){chat.append(el('p','Opted out · Replies disabled'));restoreFocus();return;}
    const key=threadKey(active);
    const quick=el('div','','campaign-quick');
    for(const q of active.quickReplies) quick.append(button(q,'Use quick reply: '+q,()=>{drafts.set(key,q);render();root.querySelector('textarea')?.focus();}));
    if(active.quickReplies.length){quick.prepend(el('small','Quick replies'));}
    chat.append(quick);
    const form=el('form','','campaign-composer'), input=el('textarea');
    input.dir='auto';input.dataset.focusKey='composer'; input.value=drafts.get(key) ?? ''; input.placeholder='Write a reply'; input.setAttribute('aria-label','Write a reply'); input.disabled=busy;
    const send=button('➤','Send from '+active.senderLabel,()=>void submit());send.dataset.focusKey='send';send.disabled=busy||!input.value.trim();
    input.oninput=()=>{drafts.set(key,input.value);send.disabled=busy||!input.value.trim();};
    input.onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();void submit();}};
    form.onsubmit=e=>{e.preventDefault();void submit();};
    async function submit(){
      const text=drafts.get(key) ?? '';
      if(busy||!text.trim()||!active||active.optedOut)return; busy=true;error='';render();
      try{await api.reply(active,text);drafts.delete(key);await refresh();}
      catch{error='Could not send reply. Check the conversation before trying again.';}
      finally{busy=false;if(selected===key)focusAfterRender='composer';render();}
    }
    form.append(input,send);chat.append(form);restoreFocus();
  }
  async function refresh(){
    loading=true;error='';render();
    try{rows=await api.list();error='';
      if(outcomes){
        outcomeError='';
        try{await Promise.all([...new Set(rows.map(r=>r.campaignId))].map(async id=>{const [statuses,results]=await Promise.all([outcomes.statuses(id),outcomes.rows(id)]);outcomeData.set(id,{statuses,rows:results});}));}
        catch{outcomeError='Could not load outcomes. Try again.';}
      }
    }
    catch{error='Could not load campaign conversations.';}
    finally{loading=false;render();}
  }
  render();void refresh();
  return ()=>{disposed=true;root.replaceChildren();};
}
