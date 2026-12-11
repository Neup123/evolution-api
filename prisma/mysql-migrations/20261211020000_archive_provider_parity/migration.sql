-- Provider parity for the archive schema and instance-scoped labels.
-- The original MySQL migration created a globally unique Label.labelId.
ALTER TABLE `Label` DROP INDEX `Label_labelId_key`, ADD UNIQUE INDEX `Label_labelId_instanceId_key` (`labelId`, `instanceId`);
-- MySQL never received the PostgreSQL 20251122003044 composite Chat uniqueness migration.
-- Fail on pre-existing duplicates rather than deleting or silently merging chats.
CREATE UNIQUE INDEX `Chat_instanceId_remoteJid_key` ON `Chat` (`instanceId`, `remoteJid`);

CREATE TABLE `ArchiveAccount` (
  `id` VARCHAR(191) NOT NULL,
  `instanceName` VARCHAR(255) NOT NULL,
  UNIQUE INDEX `ArchiveAccount_instanceName_key` (`instanceName`),
  `ownerJid` VARCHAR(100) NULL,
  `lastSequence` BIGINT NOT NULL DEFAULT 0,
  `headHash` VARCHAR(64) NULL,
  `createdAt` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updatedAt` DATETIME(6) NOT NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

CREATE TABLE `ArchivePolicy` (
  `id` VARCHAR(191) NOT NULL,
  `scope` VARCHAR(32) NOT NULL,
  `selector` JSON NOT NULL,
  `policy` JSON NOT NULL,
  `version` INTEGER NOT NULL DEFAULT 1,
  `enabled` BOOLEAN NOT NULL DEFAULT TRUE,
  `effectiveAt` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `createdAt` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updatedAt` DATETIME(6) NOT NULL,
  INDEX `ArchivePolicy_scope_enabled_effectiveAt_idx` (`scope`, `enabled`, `effectiveAt`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

CREATE TABLE `ArchiveEvent` (
  `id` VARCHAR(191) NOT NULL,
  `accountId` VARCHAR(36) NOT NULL,
  `instanceName` VARCHAR(255) NOT NULL,
  `sequence` BIGINT NOT NULL,
  `eventType` VARCHAR(100) NOT NULL,
  `entityType` VARCHAR(32) NOT NULL,
  `entityJid` VARCHAR(255) NULL,
  `messageId` VARCHAR(255) NULL,
  `occurredAt` DATETIME(6) NOT NULL,
  `capturedAt` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `projection` JSON NOT NULL,
  `payloadCiphertext` LONGBLOB NULL,
  `payloadIv` LONGBLOB NULL,
  `payloadTag` LONGBLOB NULL,
  `payloadHash` VARCHAR(64) NOT NULL,
  `previousHash` VARCHAR(64) NULL,
  `recordHash` VARCHAR(64) NOT NULL,
  `excluded` BOOLEAN NOT NULL DEFAULT FALSE,
  `purgeJobId` VARCHAR(36) NULL,
  UNIQUE INDEX `ArchiveEvent_accountId_sequence_key` (`accountId`, `sequence`),
  INDEX `ArchiveEvent_accountId_eventType_occurredAt_idx` (`accountId`, `eventType`, `occurredAt`),
  INDEX `ArchiveEvent_accountId_entityJid_occurredAt_idx` (`accountId`, `entityJid`, `occurredAt`),
  INDEX `ArchiveEvent_accountId_messageId_idx` (`accountId`, `messageId`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

CREATE TABLE `ArchiveMedia` (
  `id` VARCHAR(191) NOT NULL,
  `accountId` VARCHAR(36) NOT NULL,
  `eventId` VARCHAR(36) NOT NULL,
  `messageId` VARCHAR(255) NULL,
  `entityJid` VARCHAR(255) NULL,
  `mediaType` VARCHAR(32) NOT NULL,
  `mimeType` VARCHAR(255) NULL,
  `objectKey` VARCHAR(1024) NULL,
  `contentHash` VARCHAR(64) NULL,
  `sizeBytes` BIGINT NULL,
  `state` VARCHAR(32) NOT NULL DEFAULT 'metadata_only',
  `createdAt` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `purgedAt` DATETIME(6) NULL,
  INDEX `ArchiveMedia_accountId_entityJid_createdAt_idx` (`accountId`, `entityJid`, `createdAt`),
  INDEX `ArchiveMedia_eventId_idx` (`eventId`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

CREATE TABLE `ArchiveIdentityMapping` (
  `id` VARCHAR(191) NOT NULL,
  `accountId` VARCHAR(36) NOT NULL,
  `pnJid` VARCHAR(255) NULL,
  `lidJid` VARCHAR(255) NULL,
  `sourceEvent` VARCHAR(36) NOT NULL,
  `validFrom` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `validTo` DATETIME(6) NULL,
  INDEX `ArchiveIdentityMapping_accountId_pnJid_idx` (`accountId`, `pnJid`),
  INDEX `ArchiveIdentityMapping_accountId_lidJid_idx` (`accountId`, `lidJid`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

CREATE TABLE `ArchivePurgePreview` (
  `id` VARCHAR(191) NOT NULL,
  `accountId` VARCHAR(36) NOT NULL,
  `criteria` JSON NOT NULL,
  `summary` JSON NOT NULL,
  `confirmationHash` VARCHAR(64) NOT NULL,
  `expiresAt` DATETIME(6) NOT NULL,
  `createdAt` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

CREATE TABLE `ArchivePurgeJob` (
  `id` VARCHAR(191) NOT NULL,
  `accountId` VARCHAR(36) NOT NULL,
  `previewId` VARCHAR(36) NOT NULL,
  UNIQUE INDEX `ArchivePurgeJob_previewId_key` (`previewId`),
  `criteria` JSON NOT NULL,
  `summary` JSON NOT NULL,
  `status` VARCHAR(32) NOT NULL,
  `requestedAt` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `completedAt` DATETIME(6) NULL,
  `error` TEXT NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

CREATE TABLE `ArchivePurgeTombstone` (
  `id` VARCHAR(191) NOT NULL,
  `accountId` VARCHAR(36) NOT NULL,
  `purgeJobId` VARCHAR(36) NOT NULL,
  UNIQUE INDEX `ArchivePurgeTombstone_purgeJobId_key` (`purgeJobId`),
  `criteriaHash` VARCHAR(64) NOT NULL,
  `deletedSummary` JSON NOT NULL,
  `previousHash` VARCHAR(64) NULL,
  `tombstoneHash` VARCHAR(64) NOT NULL,
  `createdAt` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

CREATE TABLE `ArchiveAccessLog` (
  `id` VARCHAR(191) NOT NULL,
  `accountId` VARCHAR(36) NULL,
  `operation` VARCHAR(100) NOT NULL,
  `scope` VARCHAR(100) NOT NULL,
  `actorHash` VARCHAR(64) NOT NULL,
  `parameters` JSON NOT NULL,
  `result` VARCHAR(32) NOT NULL,
  `createdAt` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  INDEX `ArchiveAccessLog_accountId_createdAt_idx` (`accountId`, `createdAt`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

CREATE TABLE `ArchiveMessage` (
  `id` VARCHAR(191) NOT NULL,
  `accountId` VARCHAR(36) NOT NULL,
  `waMessageId` VARCHAR(255) NOT NULL,
  `chatJid` VARCHAR(255) NOT NULL,
  `participantJid` VARCHAR(255) NULL,
  `fromMe` BOOLEAN NULL,
  `messageType` VARCHAR(100) NULL,
  `sentAt` DATETIME(6) NOT NULL,
  `firstEventId` VARCHAR(36) NOT NULL,
  `latestRevision` INTEGER NOT NULL DEFAULT 1,
  `deletedAt` DATETIME(6) NULL,
  `createdAt` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updatedAt` DATETIME(6) NOT NULL,
  UNIQUE INDEX `ArchiveMessage_accountId_chatJid_waMessageId_key` (`accountId`, `chatJid`, `waMessageId`),
  INDEX `ArchiveMessage_accountId_chatJid_sentAt_idx` (`accountId`, `chatJid`, `sentAt`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

CREATE TABLE `ArchiveMessageRevision` (
  `id` VARCHAR(191) NOT NULL,
  `accountId` VARCHAR(36) NOT NULL,
  `archiveMessageId` VARCHAR(36) NOT NULL,
  `eventId` VARCHAR(36) NOT NULL,
  `revision` INTEGER NOT NULL,
  `projection` JSON NOT NULL,
  `occurredAt` DATETIME(6) NOT NULL,
  UNIQUE INDEX `ArchiveMessageRevision_archiveMessageId_revision_key` (`archiveMessageId`, `revision`),
  INDEX `ArchiveMessageRevision_accountId_eventId_idx` (`accountId`, `eventId`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

CREATE TABLE `ArchiveReceipt` (
  `id` VARCHAR(191) NOT NULL,
  `accountId` VARCHAR(36) NOT NULL,
  `eventId` VARCHAR(36) NOT NULL,
  `waMessageId` VARCHAR(255) NULL,
  `chatJid` VARCHAR(255) NULL,
  `participantJid` VARCHAR(255) NULL,
  `status` VARCHAR(64) NULL,
  `occurredAt` DATETIME(6) NOT NULL,
  INDEX `ArchiveReceipt_accountId_waMessageId_occurredAt_idx` (`accountId`, `waMessageId`, `occurredAt`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

CREATE TABLE `ArchiveReaction` (
  `id` VARCHAR(191) NOT NULL,
  `accountId` VARCHAR(36) NOT NULL,
  `eventId` VARCHAR(36) NOT NULL,
  `waMessageId` VARCHAR(255) NULL,
  `chatJid` VARCHAR(255) NULL,
  `participantJid` VARCHAR(255) NULL,
  `reaction` VARCHAR(64) NULL,
  `removed` BOOLEAN NOT NULL DEFAULT FALSE,
  `occurredAt` DATETIME(6) NOT NULL,
  INDEX `ArchiveReaction_accountId_waMessageId_occurredAt_idx` (`accountId`, `waMessageId`, `occurredAt`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

CREATE TABLE `ArchiveEntityRevision` (
  `id` VARCHAR(191) NOT NULL,
  `accountId` VARCHAR(36) NOT NULL,
  `eventId` VARCHAR(36) NOT NULL,
  `entityType` VARCHAR(32) NOT NULL,
  `entityJid` VARCHAR(255) NOT NULL,
  `sequence` BIGINT NOT NULL,
  `projection` JSON NOT NULL,
  `occurredAt` DATETIME(6) NOT NULL,
  UNIQUE INDEX `ArchiveEntityRevision_accou_entit_entit_seque_key` (`accountId`, `entityType`, `entityJid`, `sequence`),
  INDEX `ArchiveEntityRevision_accou_entit_entit_occur_idx` (`accountId`, `entityType`, `entityJid`, `occurredAt`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

CREATE TABLE `ArchiveGroupMembership` (
  `id` VARCHAR(191) NOT NULL,
  `accountId` VARCHAR(36) NOT NULL,
  `groupJid` VARCHAR(255) NOT NULL,
  `participantJid` VARCHAR(255) NOT NULL,
  `role` VARCHAR(32) NULL,
  `state` VARCHAR(32) NOT NULL,
  `sourceEventId` VARCHAR(36) NOT NULL,
  `validFrom` DATETIME(6) NOT NULL,
  `validTo` DATETIME(6) NULL,
  INDEX `ArchiveGroupMembership_accou_group_parti_valid_idx` (`accountId`, `groupJid`, `participantJid`, `validFrom`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

CREATE TABLE `ArchiveCall` (
  `id` VARCHAR(191) NOT NULL,
  `accountId` VARCHAR(36) NOT NULL,
  `eventId` VARCHAR(36) NOT NULL,
  `callId` VARCHAR(255) NULL,
  `peerJid` VARCHAR(255) NULL,
  `groupJid` VARCHAR(255) NULL,
  `status` VARCHAR(64) NULL,
  `video` BOOLEAN NULL,
  `occurredAt` DATETIME(6) NOT NULL,
  INDEX `ArchiveCall_accountId_peerJid_occurredAt_idx` (`accountId`, `peerJid`, `occurredAt`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

CREATE TABLE `ArchiveSyncGap` (
  `id` VARCHAR(191) NOT NULL,
  `accountId` VARCHAR(36) NOT NULL,
  `sourceEvent` VARCHAR(36) NOT NULL,
  `entityJid` VARCHAR(255) NULL,
  `gapType` VARCHAR(64) NOT NULL,
  `rangeStart` DATETIME(6) NULL,
  `rangeEnd` DATETIME(6) NULL,
  `status` VARCHAR(32) NOT NULL,
  `details` JSON NOT NULL,
  `createdAt` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `resolvedAt` DATETIME(6) NULL,
  INDEX `ArchiveSyncGap_accountId_status_createdAt_idx` (`accountId`, `status`, `createdAt`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
