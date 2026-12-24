// Provisional results endpoints; align with backend before enabling live mode.
export interface ResultRow {
  phone: string;
  language: string;
  instanceId: string;
  status: 'pending' | 'sent' | 'failed' | 'delivered';
  sentAt?: string;
  firstReplyAt?: string;
  optedOutAt?: string;
  success: boolean;
  note?: string;
  markedBy?: string;
  markedAt?: string;
}
export interface Totals {
  recipients: number; sent: number; failed: number; replied: number; optedOut: number; successes: number;
}
export interface Stats {
  totals: Totals;
  bySender: { label: string; totals: Totals }[];
  byLanguage: { label: string; totals: Totals }[];
  timeline: { day: string; sent: number; replied: number; optedOut: number; successes: number }[];
}
export interface ResultsApi {
  stats(campaignId: string): Promise<Stats>;
  outcome(campaignId: string, phone: string, success: boolean, note: string): Promise<ResultRow>;
  export(campaignId: string, format: 'csv' | 'json'): Promise<Blob>;
}
export function summarize(rows: readonly ResultRow[]): Stats {
  const totals = (items: readonly ResultRow[]): Totals => ({
    recipients: items.length,
    sent: items.filter(r => r.status === 'sent' || r.status === 'delivered').length,
    failed: items.filter(r => r.status === 'failed').length,
    replied: items.filter(r => !!r.firstReplyAt).length,
    optedOut: items.filter(r => !!r.optedOutAt).length,
    successes: items.filter(r => r.success).length,
  });
  const group = (key: 'instanceId' | 'language') => [...new Set(rows.map(r => r[key]))].sort().map(label => ({
    label, totals: totals(rows.filter(r => r[key] === label)),
  }));
  const days = new Map<string, Stats['timeline'][number]>();
  for (const r of rows) {
    for (const [time, key] of [[r.sentAt,'sent'],[r.firstReplyAt,'replied'],[r.optedOutAt,'optedOut'],[r.success ? r.markedAt : undefined,'successes']] as const) {
      if (!time) continue;
      const day = time.slice(0,10);
      const bucket = days.get(day) ?? {day,sent:0,replied:0,optedOut:0,successes:0};
      bucket[key]++;
      days.set(day,bucket);
    }
  }
  return {totals:totals(rows),bySender:group('instanceId'),byLanguage:group('language'),timeline:[...days.values()].sort((a,b)=>a.day.localeCompare(b.day))};
}
export function createResultsApi(request: (path: string, init?: RequestInit) => Promise<Response>): ResultsApi {
  const base = (id: string) => '/campaigns/' + encodeURIComponent(id);
  async function checked(path: string, init?: RequestInit) {
    const response = await request(path,init);
    if (!response.ok) throw new Error('Campaign results request failed');
    return response;
  }
  return {
    async stats(id) { return await (await checked(base(id)+'/stats')).json() as Stats; },
    async outcome(id,phone,success,note) {
      return await (await checked(base(id)+'/recipients/'+encodeURIComponent(phone)+'/outcome',{
        method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({success,note}),
      })).json() as ResultRow;
    },
    async export(id,format) { return await (await checked(base(id)+'/export?format='+format)).blob(); },
  };
}
const columns = ['phone','language','instanceId','status','sentAt','firstReplyAt','optedOutAt','success','note','markedBy','markedAt'] as const;
function csvCell(value: unknown): string {
  let text = String(value ?? '');
  // Prevent spreadsheet formula evaluation for user-provided strings.
  if (/^[=+@\-\t\r]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g,'""') + '"';
}
export function createMockResultsApi(): ResultsApi {
  const data = new Map<string,ResultRow[]>([
    ['demo-1',[
      {phone:'+12025550101',language:'en',instanceId:'demo-a',status:'delivered',sentAt:'2026-12-23T12:00:00Z',firstReplyAt:'2026-12-23T12:05:00Z',success:false},
      {phone:'+12025550103',language:'en',instanceId:'demo-b',status:'failed',success:false},
    ]],
    ['demo-2',[{phone:'+12025550102',language:'fr',instanceId:'demo-b',status:'sent',sentAt:'2026-12-23T12:00:00Z',firstReplyAt:'2026-12-23T13:00:00Z',optedOutAt:'2026-12-23T13:00:00Z',success:false}]],
  ]);
  const rows = (id: string) => data.get(id) ?? [];
  return {
    async stats(id) { return summarize(rows(id)); },
    async outcome(id,phone,success,note) {
      const row = rows(id).find(r=>r.phone===phone);
      if(!row) throw new Error('Recipient not found');
      Object.assign(row,{success,note,markedBy:'Demo operator',markedAt:new Date().toISOString()});
      return structuredClone(row);
    },
    async export(id,format) {
      return format === 'json' ? new Blob([JSON.stringify(rows(id),null,2)],{type:'application/json'}) :
        new Blob([[columns.join(','),...rows(id).map(r=>columns.map(k=>csvCell(r[k])).join(','))].join('\r\n')],{type:'text/csv'});
    },
  };
}
