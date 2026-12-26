ALTER TABLE campaigns.webhook_events
  ADD COLUMN claim_token text,
  ADD COLUMN lease_until timestamptz,
  ADD COLUMN delivery_result text,
  ADD CONSTRAINT webhook_delivery_result_check CHECK (delivery_result IN ('delivered','failed','disabled'));

CREATE INDEX webhook_pending_claims ON campaigns.webhook_events (lease_until)
  WHERE delivery_result IS NULL;
