import type { BoardApi, Conversation } from './api';

export type Filters = { campaign: string; sender: string; language: string; waiting: boolean; unread: boolean };
export const emptyFilters = (): Filters => ({campaign:'',sender:'',language:'',waiting:false,unread:false});
export function filterRows(rows: Conversation[], f: Filters): Conversation[] {
  return rows.filter(r => (!f.campaign || r.campaignId === f.campaign) &&
    (!f.sender || r.instanceId === f.sender) && (!f.language || r.language === f.language) &&
    (!f.waiting || r.waiting) && (!f.unread || r.unread > 0));
}
export function threadKey(r: Conversation): string {
  return JSON.stringify([r.campaignId,r.phone,r.instanceId]);
}
export function mountReplyBoard(root: HTMLElement, api: BoardApi): () => void {
  let rows: Conversation[] = [], selected = '', draft = '', busy = false, disposed = false;
  let error = '', loading = true;
  const filters = emptyFilters();
  function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', cls = ''): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag); node.textContent = text; node.className = cls; return node;
  }
  function button(text: string, label: string, click: () => void): HTMLButtonElement {
    const b = el('button',text); b.type='button'; b.title=label; b.setAttribute('aria-label',label); b.onclick=click; return b;
  }
  function render() {
    if (disposed) return;
    root.replaceChildren(); root.className='campaign-board';
    const list = el('section','','campaign-list');
    const chat = el('section','','campaign-chat');
    const toolbar = el('div','','campaign-filters');
    const title = el('h2','Campaign replies');
    list.append(title,toolbar);
    function dropdown(label: string, key: 'campaign'|'sender'|'language', values: [string,string][]) {
      const s = el('select'); s.setAttribute('aria-label',label);
      for(const [id,name] of [['','All '+label.toLowerCase()],...new Map(values)]){
        const o=el('option',name); o.value=id; s.append(o);
      }
      s.value=filters[key]; s.onchange=()=>{filters[key]=s.value; render();}; toolbar.append(s);
    }
    dropdown('Campaigns','campaign',rows.map(r=>[r.campaignId,r.campaignName]));
    dropdown('Sending numbers','sender',rows.map(r=>[r.instanceId,r.senderLabel]));
    dropdown('Languages','language',rows.map(r=>[r.language,r.language]));
    for(const [key,label] of [['waiting','Waiting for reply'],['unread','Unread']] as const){
      const l=el('label',label), c=el('input'); c.type='checkbox'; c.checked=filters[key];
      c.onchange=()=>{filters[key]=c.checked;render();}; l.prepend(c);toolbar.append(l);
    }
    const visible=filterRows(rows,filters);
    const active=visible.find(r=>threadKey(r)===selected);
    if(!active) selected='';
    root.dataset.open=String(!!active);
    if(loading) list.append(el('p','Loading conversations…'));
    else if(!visible.length) list.append(el('p','No matching conversations.'));
    for(const row of visible){
      const b=button('',row.phone+' · '+row.senderLabel,()=>{if(selected!==threadKey(row)) draft='';selected=threadKey(row);render();});
      b.className='campaign-thread'; b.setAttribute('aria-pressed',String(threadKey(row)===selected));
      b.append(el('strong',row.phone),el('small',row.campaignName+' · '+row.senderLabel+' · '+row.language),
        el('span',row.messages.at(-1)?.text??''),el('small',[row.unread?row.unread+' unread':'',row.waiting?'Waiting':'',row.optedOut?'Opted out':''].filter(Boolean).join(' · ')));
      list.append(b);
    }
    if(error){const alert=el('p',error);alert.setAttribute('role','alert');list.append(alert,button('↻','Retry loading',()=>void refresh()));}
    root.append(list,chat);
    if(!active){chat.append(el('p','Choose a conversation to reply.'));return;}
    const header=el('header');header.append(button('Back','Back to conversations',()=>{selected='';draft='';render();}),el('strong',active.phone),el('small','From '+active.senderLabel+' · '+active.campaignName));chat.append(header);
    const messages=el('div','','campaign-messages'); messages.setAttribute('role','log');
    for(const m of active.messages){
      const bubble=el('div','','campaign-message '+m.direction);bubble.append(el('span',m.text),el('small',new Date(m.createdAt).toLocaleString()));messages.append(bubble);
    }
    chat.append(messages);
    if(active.optedOut){chat.append(el('p','Opted out · Replies disabled'));return;}
    const quick=el('div','','campaign-quick');
    for(const q of active.quickReplies) quick.append(button(q,'Use quick reply: '+q,()=>{draft=q;render();root.querySelector('textarea')?.focus();}));
    chat.append(quick);
    const form=el('form','','campaign-composer'), input=el('textarea');
    input.value=draft; input.placeholder='Write a reply'; input.setAttribute('aria-label','Write a reply'); input.disabled=busy;
    const send=button('➤','Send from '+active.senderLabel,()=>void submit());send.disabled=busy||!draft.trim();
    input.oninput=()=>{draft=input.value;send.disabled=busy||!draft.trim();};
    form.onsubmit=e=>{e.preventDefault();void submit();};
    async function submit(){
      if(busy||!draft.trim()||!active||active.optedOut)return;
      const text=draft; const key=selected; busy=true;error='';render();
      try{await api.reply(active,text);if(selected===key)draft='';await refresh();}
      catch{error='Could not send reply. Check the conversation before trying again.';}
      finally{busy=false;render();}
    }
    form.append(input,send);chat.append(form);
  }
  async function refresh(){
    try{rows=await api.list();error='';}
    catch{error='Could not load campaign conversations.';}
    finally{loading=false;render();}
  }
  render();void refresh();
  return ()=>{disposed=true;root.replaceChildren();};
}
