BEGIN;

-- Review contexts copied Slack questions and Real-Time Search references.
DROP TABLE IF EXISTS knowledge_expiry_review_contexts;

-- If this is an upgrade from the legacy schema, purge every legacy decision
-- before dropping copied Slack-derived columns. Re-running the migration does
-- not purge records written with the minimal schema.
DO $migration$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'knowledge_expiry_verifications'
      AND column_name IN ('question', 'topic', 'evidence', 'created_at', 'updated_at')
  ) THEN
    TRUNCATE TABLE knowledge_expiry_verifications;
  END IF;
END
$migration$;

ALTER TABLE knowledge_expiry_verifications
  DROP COLUMN IF EXISTS question,
  DROP COLUMN IF EXISTS topic,
  DROP COLUMN IF EXISTS evidence,
  DROP COLUMN IF EXISTS created_at,
  DROP COLUMN IF EXISTS updated_at;

CREATE INDEX IF NOT EXISTS knowledge_expiry_verifications_verified_at_idx
ON knowledge_expiry_verifications (verified_at);

-- Verification decisions are logically retained for at most 90 days. Runtime
-- reads/writes also delete expired rows and refuse to return them.
DELETE FROM knowledge_expiry_verifications
WHERE verified_at <= NOW() - INTERVAL '90 days';

COMMIT;
