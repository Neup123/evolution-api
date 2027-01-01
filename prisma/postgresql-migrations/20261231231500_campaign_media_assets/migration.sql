-- Immutable campaign-owned source assets. Separate from message history and
-- provider-prepared media: no URL, provider key, upload token or mutable pointer.
CREATE TABLE campaigns.media_assets (
  id text PRIMARY KEY CHECK (id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  media_type text NOT NULL CHECK (media_type IN ('image','video','document')),
  mime_type text NOT NULL,
  file_name text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 120 AND octet_length(file_name)<=240),
  size_bytes integer NOT NULL CHECK (size_bytes>0),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  content bytea NOT NULL CHECK (octet_length(content)=size_bytes),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (media_type='image' AND mime_type IN ('image/jpeg','image/png') AND size_bytes<=8388608)
    OR (media_type='video' AND mime_type='video/mp4' AND size_bytes<=16777216)
    OR (media_type='document' AND mime_type='application/pdf' AND size_bytes<=16777216)
  ),
  UNIQUE (media_type,mime_type,file_name,sha256)
);
