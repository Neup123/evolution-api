ALTER TABLE "OutboundMessageAudit" ADD COLUMN "providerMessageId" VARCHAR(100);
CREATE INDEX "OutboundMessageAudit_instanceId_providerMessageId_idx" ON "OutboundMessageAudit"("instanceId", "providerMessageId");
