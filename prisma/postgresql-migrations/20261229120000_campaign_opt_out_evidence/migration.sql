-- Each inbound opt-out is attributed to the receiving instance, independently
-- of the global, phone-deduplicated suppression record.
CREATE TABLE campaigns.opt_out_evidence (
  instance_id text NOT NULL,
  message_id text NOT NULL,
  phone text NOT NULL,
  opted_out_at timestamptz NOT NULL,
  PRIMARY KEY (instance_id, message_id)
);
CREATE INDEX campaigns_opt_out_evidence_sender_time
  ON campaigns.opt_out_evidence (instance_id, opted_out_at DESC);
