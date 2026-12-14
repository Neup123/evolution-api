CREATE TABLE "GroupHistoryImport" (
  "id" TEXT NOT NULL,
  "instanceId" TEXT NOT NULL,
  "groupJid" VARCHAR(100) NOT NULL,
  "bundleId" VARCHAR(100) NOT NULL,
  "state" VARCHAR(20) NOT NULL DEFAULT 'CLAIMED',
  "count" INTEGER,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "GroupHistoryImport_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "GroupHistoryImport_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "Instance"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "GroupHistoryImport_instanceId_groupJid_bundleId_key" ON "GroupHistoryImport"("instanceId", "groupJid", "bundleId");
