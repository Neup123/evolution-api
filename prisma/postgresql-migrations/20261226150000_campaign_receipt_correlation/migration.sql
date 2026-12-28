CREATE TABLE campaigns.receipt_inbox (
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
CREATE INDEX campaign_receipt_inbox_pending ON campaigns.receipt_inbox(next_attempt_at, id) WHERE processed_at IS NULL;
