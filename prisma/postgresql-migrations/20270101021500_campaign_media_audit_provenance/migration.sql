-- Private exact campaign-media origin of an already admitted core audit.
-- No public audit field, no legacy inference/backfill, no MySQL feature dependency.
CREATE TABLE campaigns.media_audit_provenance (
  send_id text PRIMARY KEY REFERENCES campaigns.sends(id) ON DELETE RESTRICT,
  audit_id text NOT NULL UNIQUE REFERENCES "OutboundMessageAudit"(id) ON DELETE CASCADE,
  instance_id text NOT NULL,
  media_reference_id text NOT NULL CHECK (media_reference_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  media_sha256 text NOT NULL CHECK (media_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX media_audit_provenance_instance_idx ON campaigns.media_audit_provenance(instance_id);
