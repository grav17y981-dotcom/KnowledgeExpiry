import assert from "node:assert/strict";
import test from "node:test";
import {
  InMemoryVerificationStore,
  UnavailableVerificationStore,
  canonicalizeQuestion,
  createQuestionKey,
  type VerificationSaveInput,
} from "../src/services/verification-store.js";

const question = "What is our current production deployment process?";
const baseInput: VerificationSaveInput = {
  workspaceId: "T-KNOWLEDGE",
  questionKey: createQuestionKey(question),
  status: "superseded",
  verifierUserId: "U-OWNER",
};

test("creates one deterministic key for presentation-equivalent questions", () => {
  const expected = createQuestionKey("What is our deployment process?");
  assert.equal(createQuestionKey("  WHAT   is our deployment process!!!  "), expected);
  assert.equal(createQuestionKey("Ｗｈａｔ is our deployment process"), expected);
  assert.match(expected, /^q1:[a-f0-9]{64}$/u);
  assert.equal(canonicalizeQuestion("  Is this current?  "), "is this current");
  assert.doesNotMatch(expected, /deployment/iu);
});

test("saves exactly the minimal zero-copy verification record", async () => {
  const store = new InMemoryVerificationStore({
    now: () => new Date("2026-07-13T18:30:00.000Z"),
  });
  const saved = await store.save(baseInput);
  assert.equal(saved.outcome, "saved");
  if (saved.outcome !== "saved") return;

  assert.deepEqual(Object.keys(saved.record).sort(), [
    "questionKey",
    "status",
    "verifiedAt",
    "verifierUserId",
    "workspaceId",
  ].sort());
  assert.equal(saved.record.verifiedAt, "2026-07-13T18:30:00.000Z");
  const found = await store.findLatest({
    workspaceId: baseInput.workspaceId,
    questionKey: baseInput.questionKey,
  });
  assert.deepEqual(found, { outcome: "found", record: saved.record });
});

test("strictly rejects raw questions and every Slack search-derived field", async () => {
  const store = new InMemoryVerificationStore();
  const forbidden = {
    question,
    topic: "production deployment",
    reason: "A Slack source changed",
    evidence: [{
      sourceId: "C-ENGINEERING:1",
      channelId: "C-ENGINEERING",
      messageTs: "1",
      permalink: "https://example.slack.com/archives/C-ENGINEERING/p1",
      text: "copied source body",
    }],
  };
  await assert.rejects(
    store.save({ ...baseInput, ...forbidden } as unknown as VerificationSaveInput),
    /unrecognized key/iu,
  );
  await assert.rejects(
    store.save({ ...baseInput, slackToken: "must-not-be-stored" } as unknown as VerificationSaveInput),
    /unrecognized key/iu,
  );
  await assert.rejects(
    store.save({ ...baseInput, status: "likely_current" } as unknown as VerificationSaveInput),
    /invalid option/iu,
  );
});

test("isolates identical question keys by Slack workspace", async () => {
  const store = new InMemoryVerificationStore();
  await store.save(baseInput);
  assert.deepEqual(await store.findLatest({
    workspaceId: "T-OTHER",
    questionKey: baseInput.questionKey,
  }), { outcome: "not_found" });

  await store.save({
    ...baseInput,
    workspaceId: "T-OTHER",
    status: "verified_current",
    verifierUserId: "U-OTHER-OWNER",
  });
  const original = await store.findLatest({
    workspaceId: baseInput.workspaceId,
    questionKey: baseInput.questionKey,
  });
  const other = await store.findLatest({
    workspaceId: "T-OTHER",
    questionKey: baseInput.questionKey,
  });
  assert.equal(original.outcome === "found" ? original.record.status : "", "superseded");
  assert.equal(other.outcome === "found" ? other.record.status : "", "verified_current");
});

test("upserts the latest human decision without retaining prior context", async () => {
  let timestamp = "2026-07-13T18:30:00.000Z";
  const store = new InMemoryVerificationStore({ now: () => new Date(timestamp) });
  await store.save(baseInput);
  timestamp = "2026-07-14T09:15:00.000Z";
  await store.save({
    ...baseInput,
    status: "verified_current",
    verifierUserId: "U-SECOND-OWNER",
  });

  const found = await store.findLatest({
    workspaceId: baseInput.workspaceId,
    questionKey: baseInput.questionKey,
  });
  assert.equal(found.outcome, "found");
  if (found.outcome === "found") {
    assert.equal(found.record.status, "verified_current");
    assert.equal(found.record.verifierUserId, "U-SECOND-OWNER");
    assert.equal(found.record.verifiedAt, timestamp);
  }
});

test("expires and deletes decisions at the bounded retention cutoff", async () => {
  let now = new Date("2026-07-13T18:30:00.000Z");
  const store = new InMemoryVerificationStore({
    now: () => now,
    retentionMilliseconds: 1_000,
  });
  await store.save(baseInput);
  now = new Date("2026-07-13T18:30:00.999Z");
  assert.equal((await store.findLatest({
    workspaceId: baseInput.workspaceId,
    questionKey: baseInput.questionKey,
  })).outcome, "found");
  now = new Date("2026-07-13T18:30:01.000Z");
  assert.deepEqual(await store.findLatest({
    workspaceId: baseInput.workspaceId,
    questionKey: baseInput.questionKey,
  }), { outcome: "not_found" });
});

test("unavailable persistence fails open without claiming success", async () => {
  const store = new UnavailableVerificationStore("not_configured");
  assert.equal(store.available, false);
  assert.deepEqual(await store.findLatest({
    workspaceId: baseInput.workspaceId,
    questionKey: baseInput.questionKey,
  }), { outcome: "unavailable", reason: "not_configured" });
  assert.deepEqual(await store.save(baseInput), {
    outcome: "unavailable",
    reason: "not_configured",
  });
});
