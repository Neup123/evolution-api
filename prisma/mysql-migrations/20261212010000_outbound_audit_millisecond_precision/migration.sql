-- Preserve sub-second cooldown and retry-window evidence. Existing rows are retained.
ALTER TABLE `OutboundMessageAudit`
  MODIFY `requestedAt` TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  MODIFY `sentAt` TIMESTAMP(3) NULL;
