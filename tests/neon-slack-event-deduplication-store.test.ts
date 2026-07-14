import assert from "node:assert/strict";
import test from "node:test";
import {
  NeonSlackEventDeduplicationStore,
  type SlackEventDeduplicationSqlClient,
} from "../src/services/neon-slack-event-deduplication-store.js";

class FakeSqlClient implements SlackEventDeduplicationSqlClient {
  readonly calls: Array<{ query: string; params?: unknown[] }> = [];
  beginRow: Record<string, unknown> = {
    status: "processing",
    lease_token: "lease-1",
  };
  updateRows: readonly Record<string, unknown>[] = [{ delivery_id: "Ev123" }];
  failCleanup = false;
  failMutation = false;

  async query(query: string, params?: unknown[]): Promise<readonly Record<string, unknown>[]> {
    this.calls.push({ query, params });
    if (/^DELETE/iu.test(query.trim())) {
      if (this.failCleanup) throw new Error("cleanup unavailable");
      return [];
    }
    if (/^INSERT/iu.test(query.trim())) {
      if (this.failMutation) throw new Error("begin unavailable");
      return [this.beginRow];
    }
    if (/^UPDATE/iu.test(query.trim())) {
      if (this.failMutation) throw new Error("finalization unavailable");
      return this.updateRows;
    }
    return [];
  }
}

function createStore(sql: FakeSqlClient) {
  return new NeonSlackEventDeduplicationStore(sql, {
    now: () => new Date("2026-07-13T20:00:00.000Z"),
    retentionMs: 60_000,
    leaseMs: 10_000,
    createLeaseToken: () => "lease-1",
  });
}

test("initializes a payload-free lifecycle table and expiry index", async () => {
  const sql = new FakeSqlClient();
  const store = createStore(sql);

  await store.initialize();

  assert.equal(sql.calls.length, 2);
  assert.match(sql.calls[0]!.query, /knowledge_expiry_slack_event_claims/u);
  assert.match(sql.calls[0]!.query, /processing.*completed.*failed/su);
  assert.match(sql.calls[1]!.query, /expires_at_idx/u);
  assert.doesNotMatch(sql.calls.map((call) => call.query).join("\n"), /payload|message_body|slack_token/iu);
});

test("atomically acquires new, failed, or expired leases", async () => {
  const sql = new FakeSqlClient();
  const store = createStore(sql);

  assert.deepEqual(await store.begin({ workspaceId: "T-KNOWLEDGE", deliveryId: "Ev123" }), {
    outcome: "acquired",
    leaseToken: "lease-1",
  });
  const insert = sql.calls.find((call) => /^INSERT/iu.test(call.query.trim()));
  assert.ok(insert);
  assert.match(insert.query, /ON CONFLICT \(workspace_id, delivery_id\) DO UPDATE/u);
  assert.match(insert.query, /existing\.status = 'failed'/u);
  assert.match(insert.query, /existing\.lease_expires_at <= EXCLUDED\.claimed_at/u);
  assert.match(insert.query, /existing\.expires_at <= EXCLUDED\.claimed_at/u);
  assert.match(insert.query, /RETURNING status, lease_token/u);
  assert.deepEqual(insert.params, [
    "T-KNOWLEDGE",
    "Ev123",
    "lease-1",
    "2026-07-13T20:00:10.000Z",
    "2026-07-13T20:00:00.000Z",
    "2026-07-13T20:01:00.000Z",
  ]);
});

test("starts the processing lease after cleanup latency", async () => {
  const sql = new FakeSqlClient();
  let clockReads = 0;
  const store = new NeonSlackEventDeduplicationStore(sql, {
    now: () => new Date(
      clockReads++ === 0
        ? "2026-07-13T20:00:00.000Z"
        : "2026-07-13T20:00:20.000Z",
    ),
    retentionMs: 60_000,
    leaseMs: 10_000,
    createLeaseToken: () => "lease-1",
  });

  assert.deepEqual(await store.begin({ workspaceId: "T-KNOWLEDGE", deliveryId: "Ev123" }), {
    outcome: "acquired",
    leaseToken: "lease-1",
  });
  const insert = sql.calls.find((call) => /^INSERT/iu.test(call.query.trim()));
  assert.ok(insert);
  assert.deepEqual(insert.params?.slice(3), [
    "2026-07-13T20:00:30.000Z",
    "2026-07-13T20:00:20.000Z",
    "2026-07-13T20:01:20.000Z",
  ]);
});

test("reports completed deliveries as duplicates and active leases as busy", async () => {
  const completedSql = new FakeSqlClient();
  completedSql.beginRow = { status: "completed", lease_token: null };
  assert.deepEqual(
    await createStore(completedSql).begin({ workspaceId: "T-KNOWLEDGE", deliveryId: "Ev123" }),
    { outcome: "duplicate" },
  );

  const activeSql = new FakeSqlClient();
  activeSql.beginRow = { status: "processing", lease_token: "another-worker" };
  assert.deepEqual(
    await createStore(activeSql).begin({ workspaceId: "T-KNOWLEDGE", deliveryId: "Ev123" }),
    { outcome: "busy" },
  );
});

test("completes success or marks failure only for the current lease", async () => {
  const sql = new FakeSqlClient();
  const store = createStore(sql);
  const lease = {
    workspaceId: "T-KNOWLEDGE",
    deliveryId: "Ev123",
    leaseToken: "lease-1",
  };

  assert.deepEqual(await store.complete(lease), { outcome: "completed" });
  assert.match(sql.calls[0]!.query, /status = 'completed'/u);
  assert.match(sql.calls[0]!.query, /status = 'processing' AND lease_token = \$3/u);

  assert.deepEqual(await store.fail(lease), { outcome: "released" });
  assert.match(sql.calls[1]!.query, /status = 'failed'/u);

  sql.updateRows = [];
  assert.deepEqual(await store.complete(lease), { outcome: "lease_lost" });
  assert.deepEqual(await store.fail(lease), { outcome: "lease_lost" });
});

test("cleanup is bounded and does not prevent lease acquisition", async () => {
  const sql = new FakeSqlClient();
  sql.failCleanup = true;
  const store = createStore(sql);

  assert.deepEqual(await store.begin({ workspaceId: "T-KNOWLEDGE", deliveryId: "Ev123" }), {
    outcome: "acquired",
    leaseToken: "lease-1",
  });
  assert.match(sql.calls[0]!.query, /^DELETE/iu);
  assert.match(sql.calls[1]!.query, /^INSERT/iu);

  sql.failMutation = true;
  assert.deepEqual(await store.begin({ workspaceId: "T-KNOWLEDGE", deliveryId: "Ev456" }), {
    outcome: "unavailable",
    reason: "temporarily_unavailable",
  });
});
