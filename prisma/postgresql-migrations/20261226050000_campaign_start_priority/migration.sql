-- Existing started campaigns did not record start order. Give them a stable,
-- documented fallback ahead of future starts; their true order cannot be recovered.
CREATE SEQUENCE campaigns.start_order AS bigint;
CREATE TABLE campaigns.dispatch_fence (id integer PRIMARY KEY CHECK (id = 1), token text);
INSERT INTO campaigns.dispatch_fence(id, token) VALUES (1, NULL);

WITH legacy AS MATERIALIZED (
  SELECT id FROM campaigns.definitions
  WHERE COALESCE(payload->>'lifecycle', 'draft') <> 'draft'
  ORDER BY id
), numbered AS MATERIALIZED (
  SELECT id, nextval('campaigns.start_order') AS priority FROM legacy ORDER BY id
)
UPDATE campaigns.definitions d
SET payload = jsonb_set(d.payload, '{startOrder}', to_jsonb(numbered.priority::text))
FROM numbered WHERE d.id = numbered.id;
