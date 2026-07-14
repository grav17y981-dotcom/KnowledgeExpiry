CREATE TABLE IF NOT EXISTS knowledge_expiry_slack_event_claims (
  workspace_id TEXT NOT NULL,
  delivery_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('processing', 'completed', 'failed')),
  lease_token TEXT,
  lease_expires_at TIMESTAMPTZ,
  claimed_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  CHECK (
    (status = 'processing' AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)
    OR (status IN ('completed', 'failed') AND lease_token IS NULL AND lease_expires_at IS NULL)
  ),
  PRIMARY KEY (workspace_id, delivery_id)
);

CREATE INDEX IF NOT EXISTS knowledge_expiry_slack_event_claims_expires_at_idx
ON knowledge_expiry_slack_event_claims (expires_at);
