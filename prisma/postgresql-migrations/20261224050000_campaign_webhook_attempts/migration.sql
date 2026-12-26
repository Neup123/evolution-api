CREATE TABLE campaigns.webhook_attempts (
  campaign_id text NOT NULL,
  event_id text NOT NULL,
  id text NOT NULL,
  payload jsonb NOT NULL,
  PRIMARY KEY (campaign_id, event_id, id),
  FOREIGN KEY (campaign_id, event_id) REFERENCES campaigns.webhook_events(campaign_id, id) ON DELETE CASCADE
);
