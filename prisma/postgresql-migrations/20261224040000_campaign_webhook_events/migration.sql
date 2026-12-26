CREATE TABLE campaigns.webhook_events (
  campaign_id text NOT NULL REFERENCES campaigns.definitions(id) ON DELETE CASCADE,
  id text NOT NULL,
  payload jsonb NOT NULL,
  PRIMARY KEY (campaign_id, id)
);
