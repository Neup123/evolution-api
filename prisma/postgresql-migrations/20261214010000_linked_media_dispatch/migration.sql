CREATE TABLE "LinkedMediaDispatch" (
  "id" TEXT NOT NULL,
  "instanceId" TEXT NOT NULL,
  "parentHash" VARCHAR(64) NOT NULL,
  "requestKey" VARCHAR(64) NOT NULL,
  "slot" VARCHAR(80) NOT NULL,
  "state" VARCHAR(20) NOT NULL DEFAULT 'CLAIMED',
  "messageId" VARCHAR(100),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "LinkedMediaDispatch_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "LinkedMediaDispatch_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "Instance"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "LinkedMediaDispatch_request_key" ON "LinkedMediaDispatch"("instanceId", "parentHash", "requestKey");
CREATE UNIQUE INDEX "LinkedMediaDispatch_slot_key" ON "LinkedMediaDispatch"("instanceId", "parentHash", "slot");
