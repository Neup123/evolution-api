import { PrismaClient } from '@prisma/client';
import { Pool } from 'pg';
import { CampaignDispatchWorker, runCampaignTickWithLock } from '../../src/campaigns/production-dispatch';
import { PostgresCampaignStorage } from '../../src/campaigns/postgres-storage';

const [url] = process.argv.slice(2);
const fence = new Pool({ connectionString: url, max: 2 });
const db = new PrismaClient({ datasourceUrl: url });
const store = new PostgresCampaignStorage(db);
const source = {
  snapshot: async () => ({ recipients: [], contexts: new Map(), senders: [{ id: 'synthetic-fence', connected: true,
    campaignsAllowed: true, region: '+1', languages: ['en'], privateDailyCap: 10, usedToday: 0 }] }),
  contextFor: async () => ({ region: '+1' }),
};
const worker = new CampaignDispatchWorker(store, source, { send: async () => {
  process.stdout.write('dispatching\n');
  return await new Promise<never>(() => {});
} }, { startHour: 0, endHour: 24, minimumIntervalMs: 0, jitterMs: 0,
  failureThreshold: 1, breakerPauseMs: 1000, isShabbat: () => false }, () => new Date('2026-01-05T12:00:00Z'));
void runCampaignTickWithLock(fence, worker);
