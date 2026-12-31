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

/** Evidence-less suppression with an exact sender audit is an assessment, not an attributed rate. */
export async function hasUnattributedSuppression(db: CampaignDatabase, instanceId: string): Promise<boolean> {
  const rows = await db.$queryRawUnsafe<{ found: boolean }[]>(
    `SELECT EXISTS (SELECT 1 FROM campaigns.suppressions s ${exactUnattributedSuppressionPredicate}) AS found`,
    instanceId,
  );
  if (typeof rows[0]?.found !== 'boolean') throw new Error('Unattributed suppression assessment unavailable');
  return rows[0].found;
}

function safeCount(value: unknown): number | undefined {
  if (typeof value !== 'bigint' && typeof value !== 'number') return undefined;
  const count = Number(value);
  return Number.isSafeInteger(count) && count >= 0 ? count : undefined;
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
  return safeCount(rows[0]?.count);
}

/**
 * A captured opt-out's lack of attribution is not a sender-wide risk when its exact
 * canonical recipient is already globally suppressed. Unknown/conflicting identity,
 * an uncommitted suppression, or an untracked historical hold cannot prove that the
 * actual recipient is protected. Keep those residual identity safeguards fail-closed.
 * This only reads existing evidence and never clears a hold or suppression.
 */
export async function inspectUnattributedOptOutHolds(
  db: CampaignDatabase,
  instanceId: string,
): Promise<{
  present: boolean;
  blocked: boolean;
  holdActive: boolean;
  globalHoldActive: boolean;
  observations: number;
  unresolvedIdentityObservations: number;
}> {
  const rows = await db.$queryRawUnsafe<
    Array<{ instanceId: string; legacyUntracked: boolean; observations: bigint; protectedObservations: bigint }>
  >(
    `WITH active_holds AS (
       SELECT instance_id,legacy_untracked FROM campaigns.unattributed_optout_holds
       WHERE instance_id IN ($1,'')
     ), pending AS (
       SELECT o.id,o.hold_instance_id,
         CASE WHEN o.jid ~ '^[1-9][0-9]{1,14}@s[.]whatsapp[.]net$' THEN '+' || split_part(o.jid,'@',1) END AS phone,
         CASE WHEN o.jid_alt ~ '^[1-9][0-9]{1,14}@s[.]whatsapp[.]net$' THEN '+' || split_part(o.jid_alt,'@',1) END AS alt_phone
       FROM campaigns.unattributed_optout_observations o JOIN active_holds h ON h.instance_id=o.hold_instance_id
       WHERE o.resolved_at IS NULL
     )
     SELECT h.instance_id AS "instanceId",h.legacy_untracked AS "legacyUntracked",count(p.id) AS observations,
       count(p.id) FILTER (
         WHERE (p.phone IS NULL OR p.alt_phone IS NULL OR p.phone=p.alt_phone)
           AND EXISTS(SELECT 1 FROM campaigns.suppressions s WHERE s.phone=COALESCE(p.phone,p.alt_phone))
       ) AS "protectedObservations"
     FROM active_holds h LEFT JOIN pending p ON p.hold_instance_id=h.instance_id
     GROUP BY h.instance_id,h.legacy_untracked`,
    instanceId,
  );
  let observations = 0;
  let unresolvedIdentityObservations = 0;
  let holdActive = false;
  let globalHoldActive = false;
  const instances = new Set<string>();
  for (const row of rows) {
    const count = safeCount(row.observations);
    const protectedCount = safeCount(row.protectedObservations);
    if (
      (row.instanceId !== instanceId && row.instanceId !== '') ||
      instances.has(row.instanceId) ||
      typeof row.legacyUntracked !== 'boolean' ||
      count === undefined ||
      protectedCount === undefined ||
      protectedCount > count
    )
      throw new Error('Invalid unattributed opt-out observation counts');
    instances.add(row.instanceId);
    observations += count;
    unresolvedIdentityObservations += count - protectedCount;
    // A legacy aggregate (or orphan hold without its expected pending observations)
    // has no independently identified suppressed recipient. Do not invent one.
    if (row.legacyUntracked || count === 0 || count !== protectedCount) {
      if (row.instanceId === '') globalHoldActive = true;
      else holdActive = true;
    }
  }
  if (!Number.isSafeInteger(observations) || !Number.isSafeInteger(unresolvedIdentityObservations))
    throw new Error('Invalid unattributed opt-out observation totals');
  return {
    present: rows.length > 0,
    blocked: holdActive || globalHoldActive,
    holdActive,
    globalHoldActive,
    observations,
    unresolvedIdentityObservations,
  };
}
