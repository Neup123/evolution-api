// Provisional results endpoints; align with backend before enabling live mode.
export interface OutcomeStatus { id: string; name: string; color: string; countsAsSuccess: boolean }
export const defaultStatuses: readonly OutcomeStatus[] = [
  {id:'successful',name:'Successful',color:'#16804b',countsAsSuccess:true},
  {id:'not-successful',name:'Not successful',color:'#b83232',countsAsSuccess:false},
  {id:'follow-up',name:'Needs follow-up',color:'#a66a14',countsAsSuccess:false},
  {id:'pending',name:'Pending',color:'#64748b',countsAsSuccess:false},
  {id:'not-relevant',name:'Not relevant',color:'#7656a0',countsAsSuccess:false},
];
export interface ResultRow {
  phone: string;
  language: string;
  instanceId: string;
  status: 'pending' | 'sent' | 'failed' | 'delivered';
  sentAt?: string;
  firstReplyAt?: string;
  optedOutAt?: string;
  outcomeStatusId: string;
  outcomeStatusName?: string;
  assignedAt?: string;
  note?: string;
  markedBy?: string;
  markedAt?: string;
}
export interface Totals {
  recipients: number; sent: number; failed: number; replied: number; optedOut: number; successes: number;
}
export interface Stats {
  totals: Totals;
  byStatus: { status: OutcomeStatus; count: number; rate: number }[];
  bySender: { label: string; totals: Totals }[];
  byLanguage: { label: string; totals: Totals }[];
  timeline: { day: string; sent: number; replied: number; optedOut: number; successes: number }[];
}
export interface ResultsApi {
  statuses(campaignId: string): Promise<readonly OutcomeStatus[]>;
  rows(campaignId: string): Promise<ResultRow[]>;
  stats(campaignId: string): Promise<Stats>;
  outcome(campaignId: string, phone: string, statusId: string, note: string): Promise<ResultRow>;
  export(campaignId: string, format: 'csv' | 'json'): Promise<Blob>;
}
export function summarize(rows: readonly ResultRow[], statuses: readonly OutcomeStatus[]): Stats {
  const successful = new Set(statuses.filter(s=>s.countsAsSuccess).map(s=>s.id));
  const totals = (items: readonly ResultRow[]): Totals => ({
    recipients: items.length,
    sent: items.filter(r => r.status === 'sent' || r.status === 'delivered').length,
    failed: items.filter(r => r.status === 'failed').length,
    replied: items.filter(r => !!r.firstReplyAt).length,
    optedOut: items.filter(r => !!r.optedOutAt).length,
    successes: items.filter(r => successful.has(r.outcomeStatusId)).length,
  });
  const group = (key: 'instanceId' | 'language') => [...new Set(rows.map(r => r[key]))].sort().map(label => ({
    label, totals: totals(rows.filter(r => r[key] === label)),
  }));
  const days = new Map<string, Stats['timeline'][number]>();
  for (const r of rows) {
    for (const [time, key] of [[r.sentAt,'sent'],[r.firstReplyAt,'replied'],[r.optedOutAt,'optedOut'],[successful.has(r.outcomeStatusId) ? r.markedAt : undefined,'successes']] as const) {
      if (!time) continue;
      const day = time.slice(0,10);
      const bucket = days.get(day) ?? {day,sent:0,replied:0,optedOut:0,successes:0};
      bucket[key]++;
      days.set(day,bucket);
    }
  }
  return {totals:totals(rows),byStatus:statuses.map(status=>{const count=rows.filter(r=>r.outcomeStatusId===status.id).length;return {status,count,rate:rows.length?100*count/rows.length:0};}),bySender:group('instanceId'),byLanguage:group('language'),timeline:[...days.values()].sort((a,b)=>a.day.localeCompare(b.day))};
}
export function createResultsApi(request: (path: string, init?: RequestInit) => Promise<Response>): ResultsApi {
  const base = (id: string) => '/campaigns/' + encodeURIComponent(id);
  async function checked(path: string, init?: RequestInit) {
    const response = await request(path,init);
    if (!response.ok) throw new Error('Campaign results request failed');
    return response;
  }
  return {
    async statuses(id) { return await (await checked(base(id)+'/outcome-statuses')).json() as OutcomeStatus[]; },
    async rows(id) { return await (await checked(base(id)+'/export?format=json')).json() as ResultRow[]; },
    async stats(id) { return await (await checked(base(id)+'/stats')).json() as Stats; },
    async outcome(id,phone,statusId,note) {
      return await (await checked(base(id)+'/recipients/'+encodeURIComponent(phone)+'/outcome',{
        method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({statusId,note}),
      })).json() as ResultRow;
    },
    async export(id,format) { return await (await checked(base(id)+'/export?format='+format)).blob(); },
  };
}
const columns = ['phone','language','instanceId','status','sentAt','firstReplyAt','optedOutAt','outcomeStatusId','outcomeStatusName','assignedAt','note','markedBy','markedAt'] as const;
function csvCell(value: unknown): string {
  let text = String(value ?? '');
  // Prevent spreadsheet formula evaluation for user-provided strings.
  if (/^[=+@\-\t\r]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g,'""') + '"';
}
export function createMockResultsApi(config: readonly OutcomeStatus[] = defaultStatuses): ResultsApi {
  const data = new Map<string,ResultRow[]>([
    ['demo-1',[
      {phone:'+12025550101',language:'en',instanceId:'demo-a',status:'delivered',sentAt:'2026-12-23T12:00:00Z',firstReplyAt:'2026-12-23T12:05:00Z',outcomeStatusId:'pending'},
      {phone:'+12025550103',language:'en',instanceId:'demo-b',status:'failed',outcomeStatusId:'pending'},
    ]],
    ['demo-2',[{phone:'+12025550102',language:'fr',instanceId:'demo-b',status:'sent',sentAt:'2026-12-23T12:00:00Z',firstReplyAt:'2026-12-23T13:00:00Z',optedOutAt:'2026-12-23T13:00:00Z',outcomeStatusId:'pending'}]],
  ]);
  const rows = (id: string) => (data.get(id) ?? []).map(r=>({...r,outcomeStatusName:config.find(s=>s.id===r.outcomeStatusId)?.name ?? r.outcomeStatusId}));
  return {
    async statuses() { return structuredClone(config); },
    async rows(id) { return structuredClone(rows(id)); },
    async stats(id) { return summarize(rows(id),config); },
    async outcome(id,phone,statusId,note) {
      const row = data.get(id)?.find(r=>r.phone===phone);
      if(!config.some(s=>s.id===statusId)) throw new Error('Unknown outcome status');
      if(!row) throw new Error('Recipient not found');
      Object.assign(row,{outcomeStatusId:statusId,note,markedBy:'Demo operator',markedAt:new Date().toISOString()});
      return structuredClone({...row,outcomeStatusName:config.find(s=>s.id===statusId)?.name});
    },
    async export(id,format) {
      return format === 'json' ? new Blob([JSON.stringify(rows(id),null,2)],{type:'application/json'}) :
        new Blob([[columns.join(','),...rows(id).map(r=>columns.map(k=>csvCell(r[k])).join(','))].join('\r\n')],{type:'text/csv'});
    },
  };
}
