CREATE TABLE `GroupHistoryImport` (
  `id` VARCHAR(191) NOT NULL,
  `instanceId` VARCHAR(191) NOT NULL,
  `groupJid` VARCHAR(100) NOT NULL,
  `bundleId` VARCHAR(100) COLLATE utf8mb4_bin NOT NULL,
  `state` VARCHAR(20) NOT NULL DEFAULT 'CLAIMED',
  `count` INTEGER NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `GroupHistoryImport_instanceId_groupJid_bundleId_key` (`instanceId`, `groupJid`, `bundleId`),
  CONSTRAINT `GroupHistoryImport_instanceId_fkey` FOREIGN KEY (`instanceId`) REFERENCES `Instance`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
