import assert from "node:assert/strict";
import test from "node:test";
import {
  InMemorySlackEventDeduplicationStore,
} from "../src/services/slack-event-deduplication-store.js";

function createStore(options: {
  now?: () => Date;
  retentionMs?: number;
  leaseMs?: number;
} = {}) {
  let nextToken = 0;
  return new InMemorySlackEventDeduplicationStore({
    ...options,
    createLeaseToken: () => `lease-${++nextToken}`,
  });
}

test("allows one active lease and suppresses a successfully completed delivery", async () => {
  const store = createStore();
  const input = { workspaceId: "T-KNOWLEDGE", deliveryId: "Ev123" };

  const acquired = await store.begin(input);
  assert.deepEqual(acquired, { outcome: "acquired", leaseToken: "lease-1" });
  assert.deepEqual(await store.begin(input), { outcome: "busy" });
  if (acquired.outcome !== "acquired") return;

  assert.deepEqual(await store.complete({ ...input, leaseToken: acquired.leaseToken }), {
    outcome: "completed",
  });
  assert.deepEqual(await store.begin(input), { outcome: "duplicate" });
  assert.deepEqual(await store.begin({ ...input, workspaceId: "T-OTHER" }), {
    outcome: "acquired",
    leaseToken: "lease-2",
  });
});

test("reacquires a failed delivery immediately so retries are not suppressed", async () => {
  const store = createStore();
  const input = { workspaceId: "T-KNOWLEDGE", deliveryId: "Ev123" };
  const first = await store.begin(input);
  assert.equal(first.outcome, "acquired");
  if (first.outcome !== "acquired") return;

  assert.deepEqual(await store.fail({ ...input, leaseToken: first.leaseToken }), {
    outcome: "released",
  });
  assert.deepEqual(await store.begin(input), {
    outcome: "acquired",
    leaseToken: "lease-2",
  });
});

test("takes over an expired lease and rejects finalization by the old worker", async () => {
  let now = new Date("2026-07-13T20:00:00.000Z");
  const store = createStore({ now: () => now, leaseMs: 1_000 });
  const input = { workspaceId: "T-KNOWLEDGE", deliveryId: "Ev123" };
  const first = await store.begin(input);
  assert.equal(first.outcome, "acquired");
  if (first.outcome !== "acquired") return;

  now = new Date("2026-07-13T20:00:00.999Z");
  assert.deepEqual(await store.begin(input), { outcome: "busy" });
  now = new Date("2026-07-13T20:00:01.000Z");
  const takeover = await store.begin(input);
  assert.deepEqual(takeover, { outcome: "acquired", leaseToken: "lease-2" });
  assert.deepEqual(await store.complete({ ...input, leaseToken: first.leaseToken }), {
    outcome: "lease_lost",
  });
});

test("expires completed records after bounded retention", async () => {
  let now = new Date("2026-07-13T20:00:00.000Z");
  const store = createStore({ now: () => now, retentionMs: 1_000 });
  const input = { workspaceId: "T-KNOWLEDGE", deliveryId: "Ev123" };
  const acquired = await store.begin(input);
  assert.equal(acquired.outcome, "acquired");
  if (acquired.outcome !== "acquired") return;
  await store.complete({ ...input, leaseToken: acquired.leaseToken });

  now = new Date("2026-07-13T20:00:00.999Z");
  assert.deepEqual(await store.begin(input), { outcome: "duplicate" });
  now = new Date("2026-07-13T20:00:01.000Z");
  assert.deepEqual(await store.begin(input), {
    outcome: "acquired",
    leaseToken: "lease-2",
  });
});

test("strictly rejects payload fields and invalid lifecycle durations", async () => {
  const store = createStore();

  await assert.rejects(
    store.begin({
      workspaceId: "T-KNOWLEDGE",
      deliveryId: "Ev123",
      payload: "must not be retained",
    } as never),
    /unrecognized key/i,
  );
  assert.throws(
    () => createStore({ retentionMs: 0 }),
    /positive safe integer/i,
  );
  assert.throws(
    () => createStore({ leaseMs: 0 }),
    /positive safe integer/i,
  );
});
