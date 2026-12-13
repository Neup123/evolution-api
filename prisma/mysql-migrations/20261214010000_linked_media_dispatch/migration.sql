CREATE TABLE `LinkedMediaDispatch` (
  `id` VARCHAR(191) NOT NULL,
  `instanceId` VARCHAR(191) NOT NULL,
  `parentHash` VARCHAR(64) NOT NULL,
  `requestKey` VARCHAR(64) NOT NULL,
  `slot` VARCHAR(80) NOT NULL,
  `state` VARCHAR(20) NOT NULL DEFAULT 'CLAIMED',
  `messageId` VARCHAR(100),
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `LinkedMediaDispatch_instanceId_fkey` FOREIGN KEY (`instanceId`) REFERENCES `Instance`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE UNIQUE INDEX `LinkedMediaDispatch_request_key` ON `LinkedMediaDispatch`(`instanceId`, `parentHash`, `requestKey`);
CREATE UNIQUE INDEX `LinkedMediaDispatch_slot_key` ON `LinkedMediaDispatch`(`instanceId`, `parentHash`, `slot`);
