// Reply transport contract from backend PR #170, commit 64b422b.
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
export interface CampaignBoardSource {
  id: string;
  name: string;
}
export interface BoardCatalog {
  campaigns(): Promise<readonly CampaignBoardSource[]>;
  senderLabel?(instanceId: string): string;
  quickReplies?(language: string): readonly string[];
}
interface ReplyRow {
  campaignId: string;
  phone: string;
  instanceId: string;
  language: string;
  optedOut: boolean;
  replies: Message[];
}
const repliesPath = (id: string) => '/campaigns/' + encodeURIComponent(id) + '/replies';

// Campaign discovery and display metadata are supplied by the host; the
// backend currently exposes per-campaign replies, not a global board list.
export function createApi(
  request: (path: string, init?: RequestInit) => Promise<Response>,
  catalog: BoardCatalog,
): BoardApi {
  async function checked(path: string, init?: RequestInit): Promise<Response> {
    const response = await request(path, init);
    if (!response.ok) throw new Error('Campaign board request failed');
    return response;
  }
  return {
    async list() {
      const campaigns = await catalog.campaigns();
      const groups = await Promise.all(campaigns.map(async campaign => {
        const payload = await (await checked(repliesPath(campaign.id))).json() as { conversations: ReplyRow[] };
        if (!Array.isArray(payload.conversations)) throw new Error('Invalid campaign board response');
        return payload.conversations.map((row): Conversation => {
          if (row.campaignId !== campaign.id || !Array.isArray(row.replies)) {
            throw new Error('Invalid campaign conversation');
          }
          const messages = row.replies.map(({id, direction, text, createdAt}) => ({id, direction, text, createdAt}));
          return {
            campaignId: campaign.id,
            campaignName: campaign.name,
            phone: row.phone,
            instanceId: row.instanceId,
            senderLabel: catalog.senderLabel?.(row.instanceId) ?? row.instanceId,
            language: row.language,
            optedOut: row.optedOut,
            messages,
            waiting: messages.at(-1)?.direction === 'inbound',
            // No read cursor is exposed yet: do not fabricate unread counts.
            unread: 0,
            quickReplies: [...(catalog.quickReplies?.(row.language) ?? [])],
          };
        });
      }));
      return groups.flat();
    },
    async reply(thread, text) {
      if (!text.trim() || thread.optedOut) throw new Error('Reply unavailable');
      await checked(repliesPath(thread.campaignId), {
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
