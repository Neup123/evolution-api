ALTER TABLE campaigns.unattributed_optout_holds ADD COLUMN legacy_untracked boolean NOT NULL DEFAULT true;
CREATE TABLE campaigns.unattributed_optout_observations (
  id text PRIMARY KEY, hold_instance_id text NOT NULL, message_id text, jid text, jid_alt text,
  message_text text NOT NULL, occurred_at timestamptz, observed_at timestamptz NOT NULL,
  resolved_at timestamptz, resolved_instance_id text, resolved_phone text, archive_record_id text
);
CREATE INDEX unattributed_observations_hold ON campaigns.unattributed_optout_observations(hold_instance_id, resolved_at);
