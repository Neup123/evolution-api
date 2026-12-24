// Proposed reply-board transport contract; backend endpoints are pending PR #170.
export interface Message {
  id: string;
  direction: 'inbound' | 'outbound';
  text: string;
  createdAt: string;
}
export interface Conversation {
  campaignId: string;
  campaignName: string;
  phone: string;
  instanceId: string;
  senderLabel: string;
  language: string;
  unread: number;
  waiting: boolean;
  optedOut: boolean;
  messages: Message[];
  quickReplies: string[];
}
export interface BoardApi {
  list(): Promise<Conversation[]>;
  reply(thread: Conversation, text: string): Promise<void>;
}
export function createApi(request: (path: string, init?: RequestInit) => Promise<Response>): BoardApi {
  async function checked(path: string, init?: RequestInit): Promise<Response> {
    const response = await request(path, init);
    if (!response.ok) throw new Error('Campaign board request failed');
    return response;
  }
  return {
    async list() {
      return (await (await checked('/campaign/replies')).json()) as Conversation[];
    },
    async reply(thread, text) {
      if (!text.trim() || thread.optedOut) throw new Error('Reply unavailable');
      await checked('/campaign/' + encodeURIComponent(thread.campaignId) + '/reply', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({phone: thread.phone, instanceId: thread.instanceId, text: text.trim()}),
      });
    },
  };
}
export function createMockApi(): BoardApi {
  const rows: Conversation[] = [
    {campaignId:'demo-1', campaignName:'Winter event', phone:'+12025550101', instanceId:'demo-a', senderLabel:'Number A', language:'en', unread:2, waiting:true, optedOut:false, quickReplies:['Thank you for your reply!'], messages:[{id:'m1',direction:'outbound',text:'Would you like to join our winter event?',createdAt:'2026-12-23T12:00:00Z'},{id:'m2',direction:'inbound',text:'Yes, please send details.',createdAt:'2026-12-23T12:05:00Z'}]},
    {campaignId:'demo-2', campaignName:'Community update', phone:'+12025550102', instanceId:'demo-b', senderLabel:'Number B', language:'fr', unread:0, waiting:false, optedOut:true, quickReplies:['Merci !'], messages:[{id:'m3',direction:'inbound',text:'STOP',createdAt:'2026-12-23T13:00:00Z'}]},
  ];
  let serial = 0;
  return {
    async list() { return structuredClone(rows); },
    async reply(thread, text) {
      const row = rows.find(r => r.campaignId === thread.campaignId && r.phone === thread.phone && r.instanceId === thread.instanceId);
      if (!row || row.optedOut || !text.trim()) throw new Error('Reply unavailable');
      row.messages.push({id:'mock-'+(++serial),direction:'outbound',text:text.trim(),createdAt:new Date().toISOString()});
      row.waiting = false;
      row.unread = 0;
    },
  };
}
