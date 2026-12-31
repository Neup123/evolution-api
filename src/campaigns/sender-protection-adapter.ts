import { campaignNumberReady } from '../utils/outreach-warmup';
import type { CampaignDatabase } from './postgres-storage';

/** Re-read the current instance binding at the final delivery boundary. */
export async function readCampaignNumberReady(db: CampaignDatabase, instanceId: string): Promise<boolean> {
  const [binding] = await db.$queryRawUnsafe<{ settings: unknown }[]>(
    `SELECT t.settings FROM "SettingsTemplateBinding" b JOIN "SettingsTemplate" t ON t.id=b."templateId"
     WHERE b."instanceId"=$1 AND b.scope='instance' AND b.target=''`,
    instanceId,
  );
  return campaignNumberReady(binding?.settings);
}

/** Core number-template boundary; campaign code owns neither binding nor settings records. */
export async function readNumberOptOutThreshold(db: CampaignDatabase, instanceId: string): Promise<unknown> {
  const [binding] = await db.$queryRawUnsafe<{ settings: unknown }[]>(
    `SELECT t.settings FROM "SettingsTemplateBinding" b JOIN "SettingsTemplate" t ON t.id=b."templateId"
     WHERE b."instanceId"=$1 AND b.scope='instance' AND b.target=''`,
    instanceId,
  );
  if (!binding) return undefined;
  return (binding.settings as { campaigns?: { optOutPausePercent?: unknown } })?.campaigns?.optOutPausePercent;
}

/** Read-only snapshot for planning; never create or change a pause from preview. */
export async function readSenderPause(db: CampaignDatabase, instanceId: string): Promise<boolean> {
  const rows = await db.$queryRawUnsafe<{ instance_id: string }[]>(
    'SELECT instance_id FROM campaigns.sender_pauses WHERE instance_id=$1',
    instanceId,
  );
  return rows.length > 0;
}

/** An un-attributed suppression matching this sender's audit cannot be counted safely. */
export async function hasUnattributedSuppression(db: CampaignDatabase, instanceId: string): Promise<boolean> {
  const rows = await db.$queryRawUnsafe<{ found: boolean }[]>(
    `SELECT EXISTS (
       SELECT 1 FROM campaigns.suppressions s
       WHERE NOT EXISTS (SELECT 1 FROM campaigns.opt_out_evidence e WHERE e.phone=s.phone)
       AND EXISTS (SELECT 1 FROM "OutboundMessageAudit" a WHERE a."instanceId"=$1 AND a.status='SENT'
         AND (a.recipient=substring(s.phone from 2) || '@s.whatsapp.net' OR a.recipient LIKE '%@lid'))
     ) AS found`,
    instanceId,
  );
  return rows[0]?.found !== false;
}
