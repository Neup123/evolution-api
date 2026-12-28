-- Tracks the owner of a tentative cold-opening counter update until its outcome is known.
CREATE TABLE "OutboundOutreachClaim" (
  "auditId" text PRIMARY KEY REFERENCES "OutboundMessageAudit"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "instanceId" text NOT NULL,
  "recipient" varchar(100) NOT NULL,
  "claimedAt" timestamp NOT NULL,
  "previousAt" timestamp
);
CREATE INDEX "OutboundOutreachClaim_instance_recipient_idx" ON "OutboundOutreachClaim" ("instanceId", "recipient");
