import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  NeonVerificationStore,
  type VerificationSqlClient,
} from "../src/services/neon-verification-store.js";
import {
  createQuestionKey,
  type VerificationSaveInput,
} from "../src/services/verification-store.js";

const questionKey = createQuestionKey(
  "What is our current production deployment process?",
);

const input: VerificationSaveInput = {
  workspaceId: "T-WORKSPACE",
  questionKey,
  status: "superseded",
  verifierUserId: "U-OWNER",
};

class FakeSqlClient implements VerificationSqlClient {
  readonly calls: Array<{ query: string; params?: unknown[] }> = [];
  legacyColumns: readonly Record<string, unknown>[] = [];
  lookupRows: readonly Record<string, unknown>[] = [];
  failure?: Error;
  failWhen?: RegExp;

  async query(query: string, params?: unknown[]): Promise<readonly Record<string, unknown>[]> {
    this.calls.push({ query, params });
    if (this.failure && (!this.failWhen || this.failWhen.test(query))) {
      throw this.failure;
    }
    if (/information_schema\.columns/u.test(query)) return this.legacyColumns;
    if (/SELECT workspace_id, question_key, status, verifier_user_id, verified_at/u.test(query)) {
      return this.lookupRows;
    }
    return [];
  }
}

function callMatching(
  sql: FakeSqlClient,
  pattern: RegExp,
): { query: string; params?: unknown[] } {
  const call = sql.calls.find(({ query }) => pattern.test(query));
  assert.ok(call, `Expected a SQL call matching ${pattern}`);
  return call;
}

test("initializes a minimal zero-copy table, drops review state, and creates retention support", async () => {
  const sql = new FakeSqlClient();
  const store = new NeonVerificationStore(sql, {
    now: () => new Date("2026-07-14T12:00:00.000Z"),
    retentionMilliseconds: 24 * 60 * 60 * 1_000,
  });

  await store.initialize();

  const create = callMatching(sql, /CREATE TABLE IF NOT EXISTS knowledge_expiry_verifications/u);
  assert.match(create.query, /workspace_id TEXT NOT NULL/u);
  assert.match(create.query, /question_key TEXT NOT NULL/u);
  assert.match(create.query, /status TEXT NOT NULL/u);
  assert.match(create.query, /verifier_user_id TEXT NOT NULL/u);
  assert.match(create.query, /verified_at TIMESTAMPTZ NOT NULL/u);
  assert.doesNotMatch(
    create.query,
    /\bquestion\b|\btopic\b|\breason\b|\bevidence\b|source_id|channel_id|message_ts|permalink|requester_user_id|suggested_owner_user_id/iu,
  );

  assert.match(
    callMatching(sql, /DROP TABLE IF EXISTS knowledge_expiry_review_contexts/u).query,
    /DROP TABLE IF EXISTS knowledge_expiry_review_contexts/u,
  );
  assert.match(
    callMatching(sql, /CREATE INDEX IF NOT EXISTS knowledge_expiry_verifications_verified_at_idx/u).query,
    /\(verified_at\)/u,
  );
  assert.deepEqual(
    callMatching(sql, /DELETE FROM knowledge_expiry_verifications/u).params,
    ["2026-07-13T12:00:00.000Z"],
  );
  assert.equal("saveReviewContext" in store, false);
  assert.equal("findReviewContext" in store, false);
});

test("purges legacy rows before dropping every legacy copy-bearing column", async () => {
  const sql = new FakeSqlClient();
  sql.legacyColumns = [
    { column_name: "question" },
    { column_name: "topic" },
    { column_name: "evidence" },
    { column_name: "created_at" },
    { column_name: "updated_at" },
  ];
  const store = new NeonVerificationStore(sql, {
    now: () => new Date("2026-07-14T12:00:00.000Z"),
  });

  await store.initialize();

  const truncateIndex = sql.calls.findIndex(({ query }) => (
    /TRUNCATE TABLE knowledge_expiry_verifications/u.test(query)
  ));
  const alterIndex = sql.calls.findIndex(({ query }) => (
    /ALTER TABLE knowledge_expiry_verifications/u.test(query)
  ));
  assert.ok(truncateIndex >= 0);
  assert.ok(alterIndex > truncateIndex);

  const alter = sql.calls[alterIndex]!.query;
  for (const column of ["question", "topic", "evidence", "created_at", "updated_at"]) {
    assert.match(alter, new RegExp(`DROP COLUMN IF EXISTS ${column}\\b`, "u"));
  }
});

test("checked-in migration removes legacy copies and enforces bounded retention", async () => {
  const migration = await readFile(
    new URL("../../db/migrations/003_zero_copy_verification_records.sql", import.meta.url),
    "utf8",
  );
  const dropReviewAt = migration.indexOf("DROP TABLE IF EXISTS knowledge_expiry_review_contexts");
  const truncateAt = migration.indexOf("TRUNCATE TABLE knowledge_expiry_verifications");
  const dropColumnsAt = migration.indexOf("ALTER TABLE knowledge_expiry_verifications");
  const deleteExpiredAt = migration.indexOf("DELETE FROM knowledge_expiry_verifications");

  assert.ok(dropReviewAt >= 0);
  assert.ok(truncateAt > dropReviewAt);
  assert.ok(dropColumnsAt > truncateAt);
  assert.ok(deleteExpiredAt > dropColumnsAt);
  assert.match(migration, /information_schema\.columns/u);
  for (const column of ["question", "topic", "evidence", "created_at", "updated_at"]) {
    assert.match(migration, new RegExp(`DROP COLUMN IF EXISTS ${column}\\b`, "u"));
  }
  assert.match(migration, /verified_at <= NOW\(\) - INTERVAL '90 days'/u);
});

test("upserts exactly the minimal validated decision after retention cleanup", async () => {
  const sql = new FakeSqlClient();
  const store = new NeonVerificationStore(sql, {
    now: () => new Date("2026-07-14T12:00:00.000Z"),
    retentionMilliseconds: 2 * 24 * 60 * 60 * 1_000,
  });

  const result = await store.save(input);

  assert.deepEqual(result, {
    outcome: "saved",
    record: {
      ...input,
      verifiedAt: "2026-07-14T12:00:00.000Z",
    },
  });
  assert.equal(sql.calls.length, 2);
  assert.deepEqual(sql.calls[0]!.params, ["2026-07-12T12:00:00.000Z"]);

  const upsert = sql.calls[1]!;
  assert.deepEqual(upsert.params, [
    "T-WORKSPACE",
    questionKey,
    "superseded",
    "U-OWNER",
    "2026-07-14T12:00:00.000Z",
  ]);
  assert.match(upsert.query, /ON CONFLICT \(workspace_id, question_key\) DO UPDATE/u);
  assert.doesNotMatch(
    upsert.query,
    /\bquestion\b|\btopic\b|\breason\b|\bevidence\b|source_id|channel_id|message_ts|permalink|requester_user_id|suggested_owner_user_id/iu,
  );
  assert.equal(JSON.stringify(upsert.params).includes("production deployment"), false);
});

test("looks up one unexpired decision by both workspace and question key", async () => {
  const sql = new FakeSqlClient();
  sql.lookupRows = [{
    workspace_id: "T-WORKSPACE",
    question_key: questionKey,
    status: "superseded",
    verifier_user_id: "U-OWNER",
    verified_at: "2026-07-13T19:00:00.000Z",
  }];
  const store = new NeonVerificationStore(sql, {
    now: () => new Date("2026-07-14T12:00:00.000Z"),
    retentionMilliseconds: 2 * 24 * 60 * 60 * 1_000,
  });

  const result = await store.findLatest({
    workspaceId: input.workspaceId,
    questionKey: input.questionKey,
  });

  assert.deepEqual(result, {
    outcome: "found",
    record: {
      ...input,
      verifiedAt: "2026-07-13T19:00:00.000Z",
    },
  });
  assert.equal(sql.calls.length, 2);
  assert.deepEqual(sql.calls[0]!.params, ["2026-07-12T12:00:00.000Z"]);

  const lookup = sql.calls[1]!;
  assert.match(lookup.query, /WHERE workspace_id = \$1/u);
  assert.match(lookup.query, /AND question_key = \$2/u);
  assert.match(lookup.query, /AND verified_at > \$3/u);
  assert.deepEqual(lookup.params, [
    "T-WORKSPACE",
    questionKey,
    "2026-07-12T12:00:00.000Z",
  ]);
  assert.doesNotMatch(
    lookup.query,
    /\bquestion\b|\btopic\b|\breason\b|\bevidence\b|source_id|channel_id|message_ts|permalink/iu,
  );
});

test("returns not_found when the workspace-scoped lookup has no row", async () => {
  const sql = new FakeSqlClient();
  const store = new NeonVerificationStore(sql, {
    now: () => new Date("2026-07-14T12:00:00.000Z"),
  });

  assert.deepEqual(await store.findLatest({
    workspaceId: "T-OTHER",
    questionKey,
  }), { outcome: "not_found" });
});

test("database and invalid-row failures never claim a save or lookup succeeded", async () => {
  const failingSaveSql = new FakeSqlClient();
  failingSaveSql.failure = new Error("database unavailable");
  const failingSaveStore = new NeonVerificationStore(failingSaveSql);
  assert.deepEqual(await failingSaveStore.save(input), {
    outcome: "unavailable",
    reason: "temporarily_unavailable",
  });

  const failingLookupSql = new FakeSqlClient();
  failingLookupSql.failure = new Error("database unavailable");
  const failingLookupStore = new NeonVerificationStore(failingLookupSql);
  assert.deepEqual(await failingLookupStore.findLatest({
    workspaceId: input.workspaceId,
    questionKey: input.questionKey,
  }), {
    outcome: "unavailable",
    reason: "temporarily_unavailable",
  });

  const invalidRowSql = new FakeSqlClient();
  invalidRowSql.lookupRows = [{
    workspace_id: "T-WORKSPACE",
    question_key: questionKey,
    status: "likely_current",
    verifier_user_id: "U-OWNER",
    verified_at: "not-a-timestamp",
  }];
  const invalidRowStore = new NeonVerificationStore(invalidRowSql);
  assert.deepEqual(await invalidRowStore.findLatest({
    workspaceId: input.workspaceId,
    questionKey: input.questionKey,
  }), {
    outcome: "unavailable",
    reason: "temporarily_unavailable",
  });
});

test("initialization failures remain visible to the store factory", async () => {
  const sql = new FakeSqlClient();
  sql.failure = new Error("database unavailable");
  sql.failWhen = /CREATE TABLE/u;
  const store = new NeonVerificationStore(sql);

  await assert.rejects(store.initialize(), /database unavailable/u);
});
