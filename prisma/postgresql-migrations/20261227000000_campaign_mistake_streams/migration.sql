-- A stream is idle or has one unresolved reservation. No lease expires automatically:
-- an ambiguous external send must be reconciled before another message can advance it.
CREATE TABLE campaigns.mistake_streams (
  instance_id text NOT NULL,
  recipient text NOT NULL,
  interval_chars integer NOT NULL CHECK (interval_chars BETWEEN 1 AND 1000000),
  characters bigint NOT NULL DEFAULT 0 CHECK (characters >= 0),
  deferred bigint NOT NULL DEFAULT 0 CHECK (deferred >= 0),
  pending_token text,
  pending_characters bigint,
  pending_deferred bigint,
  PRIMARY KEY (instance_id, recipient),
  CHECK ((pending_token IS NULL AND pending_characters IS NULL AND pending_deferred IS NULL) OR
    (pending_token IS NOT NULL AND pending_characters IS NOT NULL AND pending_deferred IS NOT NULL AND
     pending_characters >= characters AND pending_deferred >= 0))
);
