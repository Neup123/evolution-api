ALTER TABLE `OutboundMessageAudit` ADD COLUMN `recipientCategory` VARCHAR(20) NULL;

CREATE TABLE `RecipientEngagement` (
  `id` VARCHAR(191) NOT NULL,
  `instanceId` VARCHAR(191) NOT NULL,
  `recipient` VARCHAR(100) NOT NULL,
  `firstInboundAt` DATETIME(3) NULL,
  `lastInboundAt` DATETIME(3) NULL,
  `firstOutboundAt` DATETIME(3) NULL,
  `lastOutboundAt` DATETIME(3) NULL,
  `lastOutreachAt` DATETIME(3) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `RecipientEngagement_instanceId_recipient_key` (`instanceId`, `recipient`),
  INDEX `RecipientEngagement_instanceId_lastInboundAt_idx` (`instanceId`, `lastInboundAt`),
  INDEX `RecipientEngagement_instanceId_lastOutreachAt_idx` (`instanceId`, `lastOutreachAt`),
  CONSTRAINT `RecipientEngagement_instanceId_fkey` FOREIGN KEY (`instanceId`) REFERENCES `Instance` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Normalize the recipient before grouping. MySQL's ONLY_FULL_GROUP_BY does not
-- infer that a hash expression of the grouped JSON expression is deterministic.
INSERT IGNORE INTO `RecipientEngagement` (`id`, `instanceId`, `recipient`, `firstInboundAt`, `lastInboundAt`, `firstOutboundAt`, `lastOutboundAt`, `createdAt`, `updatedAt`)
SELECT MD5(CONCAT(grouped.`instanceId`, ':', grouped.`recipient`)),
  grouped.`instanceId`, grouped.`recipient`, grouped.`firstInboundAt`, grouped.`lastInboundAt`,
  grouped.`firstOutboundAt`, grouped.`lastOutboundAt`, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3)
FROM (
  SELECT normalized.`instanceId`, normalized.`recipient`,
    MIN(CASE WHEN normalized.`fromMe` = false THEN FROM_UNIXTIME(normalized.`messageTimestamp`) END) AS `firstInboundAt`,
    MAX(CASE WHEN normalized.`fromMe` = false THEN FROM_UNIXTIME(normalized.`messageTimestamp`) END) AS `lastInboundAt`,
    MIN(CASE WHEN normalized.`fromMe` = true THEN FROM_UNIXTIME(normalized.`messageTimestamp`) END) AS `firstOutboundAt`,
    MAX(CASE WHEN normalized.`fromMe` = true THEN FROM_UNIXTIME(normalized.`messageTimestamp`) END) AS `lastOutboundAt`
  FROM (
    SELECT `instanceId`, LOWER(JSON_UNQUOTE(JSON_EXTRACT(`key`, '$.remoteJid'))) AS `recipient`,
      COALESCE(JSON_EXTRACT(`key`, '$.fromMe'), false) = true AS `fromMe`, `messageTimestamp`
    FROM `Message`
    WHERE JSON_UNQUOTE(JSON_EXTRACT(`key`, '$.remoteJid')) REGEXP '@(s\\.whatsapp\\.net|lid)$'
  ) normalized
  GROUP BY normalized.`instanceId`, normalized.`recipient`
) grouped;
