-- One durable trigger per campaign and person. completed_at is set only after a
-- send reservation exists; pending rows can be retried after worker restart.
CREATE TABLE campaigns.inbound_triggers (
  campaign_id text NOT NULL REFERENCES campaigns.definitions(id),
  phone text NOT NULL CHECK (phone ~ '^\+[1-9][0-9]{1,14}$'),
  instance_id text NOT NULL,
  message_id text NOT NULL,
  received_at timestamptz NOT NULL,
  due_at timestamptz NOT NULL,
  completed_at timestamptz,
  PRIMARY KEY (campaign_id, phone)
);
CREATE INDEX inbound_triggers_due ON campaigns.inbound_triggers(due_at) WHERE completed_at IS NULL;
