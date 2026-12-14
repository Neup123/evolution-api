ALTER TABLE "Message" ADD COLUMN "statusKind" VARCHAR(16);
UPDATE "Message" SET "statusKind" = 'group'
WHERE jsonb_typeof("message"->'groupStatusMessageV2') = 'object'
   OR jsonb_typeof("message"->'groupStatusMessage') = 'object';
UPDATE "Message" SET "statusKind" = 'personal'
WHERE "statusKind" IS NULL AND ("remoteJid" = 'status@broadcast' OR "key"->>'remoteJid' = 'status@broadcast');
