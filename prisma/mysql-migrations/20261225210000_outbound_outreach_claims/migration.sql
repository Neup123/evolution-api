CREATE TABLE `OutboundOutreachClaim` (
  `auditId` VARCHAR(191) NOT NULL,
  `instanceId` VARCHAR(191) NOT NULL,
  `recipient` VARCHAR(100) NOT NULL,
  `claimedAt` DATETIME(3) NOT NULL,
  `previousAt` DATETIME(3) NULL,
  PRIMARY KEY (`auditId`),
  INDEX `OutboundOutreachClaim_instance_recipient_idx` (`instanceId`, `recipient`),
  CONSTRAINT `OutboundOutreachClaim_auditId_fkey` FOREIGN KEY (`auditId`) REFERENCES `OutboundMessageAudit`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
