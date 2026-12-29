-- A number pause belongs to the sender, not to any one campaign.
CREATE TABLE campaigns.sender_pauses (
  instance_id text PRIMARY KEY REFERENCES "Instance"(id) ON DELETE CASCADE,
  paused_at timestamptz NOT NULL DEFAULT now(),
  threshold_percent numeric NOT NULL CHECK (threshold_percent > 0 AND threshold_percent <= 100),
  numerator integer NOT NULL CHECK (numerator > 0),
  denominator integer NOT NULL CHECK (denominator >= numerator)
);
