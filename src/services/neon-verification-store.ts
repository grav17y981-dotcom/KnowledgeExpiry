import { createNeonSqlClient } from "./neon-sql-client.js";
import {
  DEFAULT_VERIFICATION_RETENTION_MS,
  VerificationLookupInputSchema,
  VerificationRecordSchema,
  VerificationSaveInputSchema,
  type VerificationLookupInput,
  type VerificationLookupResult,
  type VerificationRecord,
  type VerificationSaveInput,
  type VerificationSaveResult,
  type VerificationStore,
} from "./verification-store.js";

export interface VerificationSqlClient {
  query(query: string, params?: unknown[]): Promise<readonly Record<string, unknown>[]>;
}

const CREATE_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS knowledge_expiry_verifications (
  workspace_id TEXT NOT NULL,
  question_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('verified_current', 'superseded', 'obsolete', 'needs_review')),
  verifier_user_id TEXT NOT NULL,
  verified_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (workspace_id, question_key)
)`;

const DROP_REVIEW_CONTEXT_TABLE_SQL = `
DROP TABLE IF EXISTS knowledge_expiry_review_contexts`;

const FIND_LEGACY_COLUMNS_SQL = `
SELECT column_name
FROM information_schema.columns
WHERE table_schema = current_schema()
  AND table_name = 'knowledge_expiry_verifications'
  AND column_name IN ('question', 'topic', 'evidence', 'created_at', 'updated_at')`;

const TRUNCATE_LEGACY_RECORDS_SQL = `
TRUNCATE TABLE knowledge_expiry_verifications`;

const DROP_LEGACY_COLUMNS_SQL = `
ALTER TABLE knowledge_expiry_verifications
  DROP COLUMN IF EXISTS question,
  DROP COLUMN IF EXISTS topic,
  DROP COLUMN IF EXISTS evidence,
  DROP COLUMN IF EXISTS created_at,
  DROP COLUMN IF EXISTS updated_at`;

const CREATE_VERIFIED_AT_INDEX_SQL = `
CREATE INDEX IF NOT EXISTS knowledge_expiry_verifications_verified_at_idx
ON knowledge_expiry_verifications (verified_at)`;

const DELETE_EXPIRED_SQL = `
DELETE FROM knowledge_expiry_verifications
WHERE verified_at <= $1`;

function normalizeTimestamp(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value !== "string") throw new Error("Invalid verification timestamp");
  return new Date(value).toISOString();
}

function rowToRecord(row: Record<string, unknown>): VerificationRecord {
  return VerificationRecordSchema.parse({
    workspaceId: row.workspace_id,
    questionKey: row.question_key,
    status: row.status,
    verifierUserId: row.verifier_user_id,
    verifiedAt: normalizeTimestamp(row.verified_at),
  });
}

function validateRetentionMilliseconds(value: number): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error("Verification retention must be a positive safe integer");
  }
  return value;
}

export type NeonVerificationStoreOptions = {
  now?: () => Date;
  retentionMilliseconds?: number;
};

/** Durable zero-copy verification persistence backed by Neon Postgres. */
export class NeonVerificationStore implements VerificationStore {
  readonly available = true;
  readonly #sql: VerificationSqlClient;
  readonly #now: () => Date;
  readonly #retentionMilliseconds: number;

  constructor(sql: VerificationSqlClient, options: NeonVerificationStoreOptions = {}) {
    this.#sql = sql;
    this.#now = options.now ?? (() => new Date());
    this.#retentionMilliseconds = validateRetentionMilliseconds(
      options.retentionMilliseconds ?? DEFAULT_VERIFICATION_RETENTION_MS,
    );
  }

  static fromDatabaseUrl(databaseUrl: string, options: NeonVerificationStoreOptions = {}): NeonVerificationStore {
    return new NeonVerificationStore(createNeonSqlClient(databaseUrl), options);
  }

  #cutoff(now = this.#now()): string {
    return new Date(now.valueOf() - this.#retentionMilliseconds).toISOString();
  }

  async #deleteExpired(now = this.#now()): Promise<void> {
    await this.#sql.query(DELETE_EXPIRED_SQL, [this.#cutoff(now)]);
  }

  async initialize(): Promise<void> {
    await this.#sql.query(CREATE_TABLE_SQL);
    await this.#sql.query(DROP_REVIEW_CONTEXT_TABLE_SQL);
    const legacyColumns = await this.#sql.query(FIND_LEGACY_COLUMNS_SQL);
    if (legacyColumns.length > 0) {
      // Old records were derived from copied Slack questions and RTS references.
      // Purge them before removing the legacy columns rather than transforming them.
      await this.#sql.query(TRUNCATE_LEGACY_RECORDS_SQL);
      await this.#sql.query(DROP_LEGACY_COLUMNS_SQL);
    }
    await this.#sql.query(CREATE_VERIFIED_AT_INDEX_SQL);
    await this.#deleteExpired();
  }

  async save(rawInput: VerificationSaveInput): Promise<VerificationSaveResult> {
    const input = VerificationSaveInputSchema.parse(rawInput);
    const now = this.#now();
    const record = VerificationRecordSchema.parse({
      ...input,
      verifiedAt: now.toISOString(),
    });

    try {
      await this.#deleteExpired(now);
      await this.#sql.query(
        `INSERT INTO knowledge_expiry_verifications (
          workspace_id, question_key, status, verifier_user_id, verified_at
        ) VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (workspace_id, question_key) DO UPDATE SET
          status = EXCLUDED.status,
          verifier_user_id = EXCLUDED.verifier_user_id,
          verified_at = EXCLUDED.verified_at`,
        [
          record.workspaceId,
          record.questionKey,
          record.status,
          record.verifierUserId,
          record.verifiedAt,
        ],
      );
      return { outcome: "saved", record: VerificationRecordSchema.parse(record) };
    } catch {
      return { outcome: "unavailable", reason: "temporarily_unavailable" };
    }
  }

  async findLatest(rawInput: VerificationLookupInput): Promise<VerificationLookupResult> {
    const input = VerificationLookupInputSchema.parse(rawInput);
    const now = this.#now();
    const cutoff = this.#cutoff(now);
    try {
      await this.#deleteExpired(now);
      const rows = await this.#sql.query(
        `SELECT workspace_id, question_key, status, verifier_user_id, verified_at
         FROM knowledge_expiry_verifications
         WHERE workspace_id = $1
           AND question_key = $2
           AND verified_at > $3
         LIMIT 1`,
        [input.workspaceId, input.questionKey, cutoff],
      );
      const row = rows[0];
      return row ? { outcome: "found", record: rowToRecord(row) } : { outcome: "not_found" };
    } catch {
      return { outcome: "unavailable", reason: "temporarily_unavailable" };
    }
  }
}
