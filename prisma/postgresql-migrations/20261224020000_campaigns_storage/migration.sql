CREATE SCHEMA IF NOT EXISTS campaigns;

CREATE TABLE campaigns.definitions (
  id text PRIMARY KEY,
  payload jsonb NOT NULL
);
CREATE TABLE campaigns.recipients (
  campaign_id text NOT NULL REFERENCES campaigns.definitions(id),
  phone text NOT NULL CHECK (phone ~ '^\+[1-9][0-9]{1,14}$'),
  payload jsonb NOT NULL,
  PRIMARY KEY (campaign_id, phone)
);
CREATE TABLE campaigns.sends (
  id text PRIMARY KEY,
  campaign_id text NOT NULL,
  phone text NOT NULL,
  payload jsonb NOT NULL,
  FOREIGN KEY (campaign_id, phone) REFERENCES campaigns.recipients(campaign_id, phone)
);
CREATE UNIQUE INDEX campaigns_one_active_send
  ON campaigns.sends(campaign_id, phone)
  WHERE (payload->>'state') <> 'released';
CREATE TABLE campaigns.replies (
  campaign_id text NOT NULL REFERENCES campaigns.definitions(id),
  instance_id text NOT NULL,
  message_id text NOT NULL,
  payload jsonb NOT NULL,
  PRIMARY KEY (campaign_id, instance_id, message_id)
);
CREATE TABLE campaigns.suppressions (
  phone text PRIMARY KEY,
  payload jsonb NOT NULL
);
CREATE TABLE campaigns.requests (
  campaign_id text NOT NULL REFERENCES campaigns.definitions(id),
  operation text NOT NULL CHECK (operation IN ('import', 'start')),
  key text NOT NULL,
  payload jsonb NOT NULL,
  PRIMARY KEY (campaign_id, operation, key)
);
