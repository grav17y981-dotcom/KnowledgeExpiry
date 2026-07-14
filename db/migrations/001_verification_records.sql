CREATE TABLE IF NOT EXISTS knowledge_expiry_verifications (
  workspace_id TEXT NOT NULL,
  question_key TEXT NOT NULL,
  question TEXT NOT NULL,
  topic TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('verified_current', 'superseded', 'obsolete', 'needs_review')),
  verifier_user_id TEXT NOT NULL,
  verified_at TIMESTAMPTZ NOT NULL,
  evidence JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (workspace_id, question_key)
);

CREATE TABLE IF NOT EXISTS knowledge_expiry_review_contexts (
  workspace_id TEXT NOT NULL,
  question_key TEXT NOT NULL,
  question TEXT NOT NULL,
  topic TEXT NOT NULL,
  requester_user_id TEXT NOT NULL,
  detected_status TEXT NOT NULL,
  reason TEXT NOT NULL,
  suggested_owner_user_id TEXT,
  evidence JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (workspace_id, question_key)
);
