-- A blank sender denotes an opt-out whose receiving instance could not be established.
CREATE TABLE campaigns.unattributed_optout_holds (
  instance_id text PRIMARY KEY,
  observed_at timestamptz NOT NULL DEFAULT now()
);
