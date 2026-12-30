import { Pool } from 'pg';
import { runCampaignTickWithLock } from '../../src/campaigns/production-dispatch';

const [url, campaignId, phone, sendId] = process.argv.slice(2);
const fence = new Pool({ connectionString: url, max: 2 });
const writer = new Pool({ connectionString: url, max: 2 });
void runCampaignTickWithLock(fence, { tick: async () => {
  const at = new Date().toISOString();
  await writer.query('INSERT INTO campaigns.sends (id, campaign_id, phone, payload) VALUES ($1,$2,$3,$4::jsonb)',
    [sendId, campaignId, phone, JSON.stringify({ id: sendId, campaignId, phone, instanceId: 'synthetic-fence', language: 'en', state: 'dispatching', createdAt: at, updatedAt: at })]);
  process.stdout.write('dispatching\n');
  await new Promise(() => {});
} });
