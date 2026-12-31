-- Sender-wide receipts have an independent inbox: a campaign receipt can be
-- applied before the corresponding outbound audit receives its provider ID.
CREATE TABLE campaigns.sender_receipt_inbox (
  id bigserial PRIMARY KEY,
  instance_id text NOT NULL,
  jid text NOT NULL,
  message_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('delivered', 'read')),
  occurred_at timestamptz NOT NULL,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  UNIQUE (instance_id, jid, message_id, kind)
);
CREATE INDEX sender_receipt_inbox_pending ON campaigns.sender_receipt_inbox(next_attempt_at, id)
  WHERE processed_at IS NULL;

CREATE TABLE campaigns.sender_receipts (
  audit_id text NOT NULL REFERENCES "OutboundMessageAudit"(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('delivered', 'read')),
  occurred_at timestamptz NOT NULL,
  PRIMARY KEY (audit_id, kind)
);
