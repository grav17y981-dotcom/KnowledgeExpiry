import { createNeonSqlClient } from "./neon-sql-client.js";
import {
  DEFAULT_SLACK_EVENT_LEASE_MS,
  DEFAULT_SLACK_EVENT_RETENTION_MS,
  SlackEventDeduplicationBeginInputSchema,
  SlackEventDeduplicationLeaseInputSchema,
  validatePositiveSafeInteger,
  type SlackEventDeduplicationBeginInput,
  type SlackEventDeduplicationBeginResult,
  type SlackEventDeduplicationCompleteResult,
  type SlackEventDeduplicationFailResult,
  type SlackEventDeduplicationLeaseInput,
  type SlackEventDeduplicationStore,
} from "./slack-event-deduplication-store.js";
import { randomUUID } from "node:crypto";

export interface SlackEventDeduplicationSqlClient {
  query(query: string, params?: unknown[]): Promise<readonly Record<string, unknown>[]>;
}

const CREATE_TABLE_SQL = `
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
)`;

const CREATE_EXPIRY_INDEX_SQL = `
CREATE INDEX IF NOT EXISTS knowledge_expiry_slack_event_claims_expires_at_idx
ON knowledge_expiry_slack_event_claims (expires_at)`;

const DEFAULT_CLEANUP_INTERVAL_MS = 60 * 60 * 1_000;

export type NeonSlackEventDeduplicationStoreOptions = {
  now?: () => Date;
  retentionMs?: number;
  leaseMs?: number;
  cleanupIntervalMs?: number;
  createLeaseToken?: () => string;
};

function readNow(now: () => Date): { date: Date; milliseconds: number } {
  const date = now();
  const milliseconds = date.valueOf();
  if (!Number.isFinite(milliseconds)) {
    throw new Error("Slack event lifecycle clock returned an invalid date");
  }
  return { date, milliseconds };
}

/** Durable, retry-safe Slack delivery lifecycle backed by Neon Postgres. */
export class NeonSlackEventDeduplicationStore
implements SlackEventDeduplicationStore {
  readonly #sql: SlackEventDeduplicationSqlClient;
  readonly #now: () => Date;
  readonly #retentionMs: number;
  readonly #leaseMs: number;
  readonly #cleanupIntervalMs: number;
  readonly #createLeaseToken: () => string;
  #lastSuccessfulCleanupAt?: number;

  constructor(
    sql: SlackEventDeduplicationSqlClient,
    options: NeonSlackEventDeduplicationStoreOptions = {},
  ) {
    this.#sql = sql;
    this.#now = options.now ?? (() => new Date());
    this.#retentionMs = validatePositiveSafeInteger(
      options.retentionMs ?? DEFAULT_SLACK_EVENT_RETENTION_MS,
      "Slack event retention",
    );
    this.#leaseMs = validatePositiveSafeInteger(
      options.leaseMs ?? DEFAULT_SLACK_EVENT_LEASE_MS,
      "Slack event lease",
    );
    this.#cleanupIntervalMs = validatePositiveSafeInteger(
      options.cleanupIntervalMs ?? DEFAULT_CLEANUP_INTERVAL_MS,
      "Slack event cleanup interval",
    );
    this.#createLeaseToken = options.createLeaseToken ?? randomUUID;
  }

  static fromDatabaseUrl(
    databaseUrl: string,
    options: NeonSlackEventDeduplicationStoreOptions = {},
  ): NeonSlackEventDeduplicationStore {
    return new NeonSlackEventDeduplicationStore(createNeonSqlClient(databaseUrl), options);
  }

  async initialize(): Promise<void> {
    await this.#sql.query(CREATE_TABLE_SQL);
    await this.#sql.query(CREATE_EXPIRY_INDEX_SQL);
  }

  async begin(
    rawInput: SlackEventDeduplicationBeginInput,
  ): Promise<SlackEventDeduplicationBeginResult> {
    const input = SlackEventDeduplicationBeginInputSchema.parse(rawInput);
    const leaseToken = SlackEventDeduplicationLeaseInputSchema.shape.leaseToken.parse(
      this.#createLeaseToken(),
    );
    const cleanupNow = readNow(this.#now);
    await this.#cleanupExpiredIfDue(cleanupNow.date, cleanupNow.milliseconds);

    // Cleanup can consume most of a slow Neon request timeout. Start the lease
    // afterward so maintenance latency never shortens the processing window.
    const { date: now, milliseconds: nowMs } = readNow(this.#now);

    try {
      const rows = await this.#sql.query(
        `INSERT INTO knowledge_expiry_slack_event_claims AS existing (
          workspace_id, delivery_id, status, lease_token, lease_expires_at,
          claimed_at, expires_at, updated_at
        ) VALUES ($1, $2, 'processing', $3, $4, $5, $6, $5)
        ON CONFLICT (workspace_id, delivery_id) DO UPDATE SET
          status = CASE
            WHEN existing.status = 'failed'
              OR existing.expires_at <= EXCLUDED.claimed_at
              OR (existing.status = 'processing' AND existing.lease_expires_at <= EXCLUDED.claimed_at)
            THEN 'processing' ELSE existing.status END,
          lease_token = CASE
            WHEN existing.status = 'failed'
              OR existing.expires_at <= EXCLUDED.claimed_at
              OR (existing.status = 'processing' AND existing.lease_expires_at <= EXCLUDED.claimed_at)
            THEN EXCLUDED.lease_token ELSE existing.lease_token END,
          lease_expires_at = CASE
            WHEN existing.status = 'failed'
              OR existing.expires_at <= EXCLUDED.claimed_at
              OR (existing.status = 'processing' AND existing.lease_expires_at <= EXCLUDED.claimed_at)
            THEN EXCLUDED.lease_expires_at ELSE existing.lease_expires_at END,
          claimed_at = CASE
            WHEN existing.status = 'failed'
              OR existing.expires_at <= EXCLUDED.claimed_at
              OR (existing.status = 'processing' AND existing.lease_expires_at <= EXCLUDED.claimed_at)
            THEN EXCLUDED.claimed_at ELSE existing.claimed_at END,
          expires_at = CASE
            WHEN existing.status = 'failed'
              OR existing.expires_at <= EXCLUDED.claimed_at
              OR (existing.status = 'processing' AND existing.lease_expires_at <= EXCLUDED.claimed_at)
            THEN EXCLUDED.expires_at ELSE existing.expires_at END,
          updated_at = CASE
            WHEN existing.status = 'failed'
              OR existing.expires_at <= EXCLUDED.claimed_at
              OR (existing.status = 'processing' AND existing.lease_expires_at <= EXCLUDED.claimed_at)
            THEN EXCLUDED.updated_at ELSE existing.updated_at END
        RETURNING status, lease_token`,
        [
          input.workspaceId,
          input.deliveryId,
          leaseToken,
          new Date(nowMs + this.#leaseMs).toISOString(),
          now.toISOString(),
          new Date(nowMs + this.#retentionMs).toISOString(),
        ],
      );
      const row = rows[0];
      if (row?.status === "processing" && row.lease_token === leaseToken) {
        return { outcome: "acquired", leaseToken };
      }
      if (row?.status === "completed") return { outcome: "duplicate" };
      if (row?.status === "processing") return { outcome: "busy" };
      return { outcome: "unavailable", reason: "temporarily_unavailable" };
    } catch {
      return { outcome: "unavailable", reason: "temporarily_unavailable" };
    }
  }

  async complete(
    rawInput: SlackEventDeduplicationLeaseInput,
  ): Promise<SlackEventDeduplicationCompleteResult> {
    const input = SlackEventDeduplicationLeaseInputSchema.parse(rawInput);
    const { date: now, milliseconds: nowMs } = readNow(this.#now);
    try {
      const rows = await this.#sql.query(
        `UPDATE knowledge_expiry_slack_event_claims
         SET status = 'completed', lease_token = NULL, lease_expires_at = NULL,
             expires_at = $5, updated_at = $4
         WHERE workspace_id = $1 AND delivery_id = $2
           AND status = 'processing' AND lease_token = $3
         RETURNING delivery_id`,
        [
          input.workspaceId,
          input.deliveryId,
          input.leaseToken,
          now.toISOString(),
          new Date(nowMs + this.#retentionMs).toISOString(),
        ],
      );
      return rows.length > 0 ? { outcome: "completed" } : { outcome: "lease_lost" };
    } catch {
      return { outcome: "unavailable", reason: "temporarily_unavailable" };
    }
  }

  async fail(
    rawInput: SlackEventDeduplicationLeaseInput,
  ): Promise<SlackEventDeduplicationFailResult> {
    const input = SlackEventDeduplicationLeaseInputSchema.parse(rawInput);
    const { date: now, milliseconds: nowMs } = readNow(this.#now);
    try {
      const rows = await this.#sql.query(
        `UPDATE knowledge_expiry_slack_event_claims
         SET status = 'failed', lease_token = NULL, lease_expires_at = NULL,
             expires_at = $5, updated_at = $4
         WHERE workspace_id = $1 AND delivery_id = $2
           AND status = 'processing' AND lease_token = $3
         RETURNING delivery_id`,
        [
          input.workspaceId,
          input.deliveryId,
          input.leaseToken,
          now.toISOString(),
          new Date(nowMs + this.#retentionMs).toISOString(),
        ],
      );
      return rows.length > 0 ? { outcome: "released" } : { outcome: "lease_lost" };
    } catch {
      return { outcome: "unavailable", reason: "temporarily_unavailable" };
    }
  }

  async #cleanupExpiredIfDue(now: Date, nowMs: number): Promise<void> {
    if (
      this.#lastSuccessfulCleanupAt !== undefined
      && nowMs - this.#lastSuccessfulCleanupAt < this.#cleanupIntervalMs
    ) {
      return;
    }

    try {
      await this.#sql.query(
        "DELETE FROM knowledge_expiry_slack_event_claims WHERE expires_at <= $1",
        [now.toISOString()],
      );
      this.#lastSuccessfulCleanupAt = nowMs;
    } catch {
      // Acquisition remains safe because the atomic upsert can take over an
      // expired row even when opportunistic retention cleanup is unavailable.
    }
  }
}
