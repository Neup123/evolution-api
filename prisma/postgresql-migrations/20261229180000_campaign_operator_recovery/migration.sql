ALTER TABLE campaigns.sender_pauses ADD COLUMN generation text NOT NULL DEFAULT gen_random_uuid()::text;
ALTER TABLE campaigns.unattributed_optout_holds ADD COLUMN generation text NOT NULL DEFAULT gen_random_uuid()::text;

CREATE TABLE campaigns.sender_operator_actions (
  id text PRIMARY KEY,
  instance_id text NOT NULL,
  target text NOT NULL,
  generation text NOT NULL,
  action text NOT NULL,
  outcome text NOT NULL,
  operator text NOT NULL,
  evidence text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sender_operator_actions_instance_time ON campaigns.sender_operator_actions(instance_id,recorded_at DESC);

CREATE TABLE campaigns.follow_up_dispositions (
  campaign_id text NOT NULL REFERENCES campaigns.definitions(id),
  phone text NOT NULL,
  operator text NOT NULL,
  evidence text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(campaign_id,phone)
);
CREATE TABLE campaigns.follow_up_operator_actions (
  id text PRIMARY KEY,
  campaign_id text NOT NULL,
  phone text NOT NULL,
  action text NOT NULL,
  operator text NOT NULL,
  evidence text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now()
);
