import type { CampaignDatabase } from './postgres-storage';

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
