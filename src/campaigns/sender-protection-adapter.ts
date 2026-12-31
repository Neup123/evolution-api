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

/** Core number-template boundary; undefined is missing, explicit malformed values must survive for fail-closed evaluation. */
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

/**
 * Only an exact canonical phone/JID and a SENT audit on this sender are evidence of a match.
 * The global recipient suppression stays authoritative. An arbitrary LID audit is not proof
 * that this sender ever contacted that phone. Invalid historical phone keys cannot be joined.
 */
const exactUnattributedSuppressionPredicate = `
     WHERE s.phone ~ '^[+][1-9][0-9]{1,14}$'
       AND NOT EXISTS (SELECT 1 FROM campaigns.opt_out_evidence e WHERE e.phone=s.phone)
       AND EXISTS (SELECT 1 FROM "OutboundMessageAudit" a WHERE a."instanceId"=$1 AND a.status='SENT'
         AND a.recipient=(replace(s.phone, '+', '') || '@s.whatsapp.net'))`;

/** An evidence-less suppression with an exact sender audit cannot be counted safely. */
export async function hasUnattributedSuppression(db: CampaignDatabase, instanceId: string): Promise<boolean> {
  const rows = await db.$queryRawUnsafe<{ found: boolean }[]>(
    `SELECT EXISTS (SELECT 1 FROM campaigns.suppressions s ${exactUnattributedSuppressionPredicate}) AS found`,
    instanceId,
  );
  return rows[0]?.found !== false;
}

/** Operator readback only: count matched suppression rows, not duplicate audit events or hidden LID guesses. */
export async function countUnattributedSuppressions(
  db: CampaignDatabase,
  instanceId: string,
): Promise<number | undefined> {
  const rows = await db.$queryRawUnsafe<{ count: bigint }[]>(
    `SELECT count(*) AS count FROM campaigns.suppressions s ${exactUnattributedSuppressionPredicate}`,
    instanceId,
  );
  const count = Number(rows[0]?.count);
  return Number.isSafeInteger(count) && count >= 0 ? count : undefined;
}
