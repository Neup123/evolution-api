ALTER TABLE campaigns.webhook_events
  ADD COLUMN delivery_failures integer NOT NULL DEFAULT 0,
  ADD COLUMN next_attempt_at timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT webhook_delivery_failures_nonnegative CHECK (delivery_failures >= 0);
CREATE INDEX webhook_retry_due ON campaigns.webhook_events (next_attempt_at, lease_until)
  WHERE delivery_result IS NULL;
