import assert from "node:assert/strict";
import test from "node:test";
import {
  FRESHNESS_ACTIONS,
  FRESHNESS_ACTION_IDS,
  OWNER_SELECT_ACTION_ID,
  encodeFreshnessActionValue,
  ownerSelectBlockId,
  parseFreshnessActionValue,
  questionKeyFor,
  readOwnerSelectContext,
  validateSelectedOwnerUserId,
} from "../src/schemas/verification-action.js";

const signingSecret = "test-signing-secret-never-use-in-production";
const workspaceId = "T1234567890";
const requesterUserId = "U1234567890";
const ownerUserId = "U0987654321";
const question = "What is our current production deployment process?";
const questionKey = questionKeyFor(question);
const issuedAt = 1_783_958_400;
const now = issuedAt * 1_000;
const nonce = "AAAAAAAAAAA";

test("round-trips every stable callback with signed zero-copy context", () => {
  for (const action of FRESHNESS_ACTIONS) {
    const requiresOwner = action === "request_confirmation" || action === "not_owner";
    const encoded = encodeFreshnessActionValue(action, {
      workspaceId,
      questionKey,
      requesterUserId,
      ...(requiresOwner ? { ownerUserId } : {}),
      issuedAt,
      nonce,
    }, signingSecret);

    assert.ok(encoded.length < 2_000);
    assert.doesNotMatch(encoded, /production deployment|C123|171000|slack\.com/iu);
    const parsed = parseFreshnessActionValue(FRESHNESS_ACTION_IDS[action], encoded, {
      signingSecret,
      workspaceId,
      now,
    });
    assert.equal(parsed.action, action);
    assert.equal(parsed.questionKey, questionKey);
    assert.equal(parsed.requesterUserId, requesterUserId);
    assert.equal(parsed.ownerUserId, requiresOwner ? ownerUserId : undefined);
  }
});

test("rejects action mismatch, tampering, wrong secret, and wrong workspace", () => {
  const encoded = encodeFreshnessActionValue("mark_still_current", {
    workspaceId,
    questionKey,
    requesterUserId,
    ownerUserId,
    issuedAt,
    nonce,
  }, signingSecret);

  assert.throws(
    () => parseFreshnessActionValue(FRESHNESS_ACTION_IDS.mark_superseded, encoded, {
      signingSecret,
      workspaceId,
      now,
    }),
    /does not match/iu,
  );

  const tampered = JSON.stringify({
    ...(JSON.parse(encoded) as Record<string, unknown>),
    requesterUserId: "UATTACKER",
  });
  assert.throws(
    () => parseFreshnessActionValue(FRESHNESS_ACTION_IDS.mark_still_current, tampered, {
      signingSecret,
      workspaceId,
      now,
    }),
    /signature/iu,
  );
  assert.throws(
    () => parseFreshnessActionValue(FRESHNESS_ACTION_IDS.mark_still_current, encoded, {
      signingSecret: "another-signing-secret",
      workspaceId,
      now,
    }),
    /signature/iu,
  );
  assert.throws(
    () => parseFreshnessActionValue(FRESHNESS_ACTION_IDS.mark_still_current, encoded, {
      signingSecret,
      workspaceId: "TOTHERWORKSPACE",
      now,
    }),
    /another workspace/iu,
  );
});

test("enforces action expiry, boundary, and future clock skew", () => {
  const encoded = encodeFreshnessActionValue("dismiss", {
    workspaceId,
    questionKey,
    requesterUserId,
    issuedAt,
    nonce,
  }, signingSecret);
  const expiresAt = issuedAt + 24 * 60 * 60;

  assert.doesNotThrow(() => parseFreshnessActionValue(FRESHNESS_ACTION_IDS.dismiss, encoded, {
    signingSecret,
    workspaceId,
    now: expiresAt * 1_000,
  }));
  assert.throws(() => parseFreshnessActionValue(FRESHNESS_ACTION_IDS.dismiss, encoded, {
    signingSecret,
    workspaceId,
    now: (expiresAt + 1) * 1_000,
  }), /expired/iu);

  const future = encodeFreshnessActionValue("dismiss", {
    workspaceId,
    questionKey,
    requesterUserId,
    issuedAt: issuedAt + 301,
    nonce,
  }, signingSecret);
  assert.throws(() => parseFreshnessActionValue(FRESHNESS_ACTION_IDS.dismiss, future, {
    signingSecret,
    workspaceId,
    now,
  }), /future/iu);
});

test("strictly rejects malformed values and ownerless owner actions", () => {
  assert.throws(
    () => parseFreshnessActionValue(FRESHNESS_ACTION_IDS.dismiss, "not-json", {
      signingSecret,
      workspaceId,
      now,
    }),
    /JSON/iu,
  );
  assert.throws(() => encodeFreshnessActionValue("request_confirmation", {
    workspaceId,
    questionKey,
    requesterUserId,
    issuedAt,
    nonce,
  }, signingSecret), /requires an authenticated owner/iu);
  assert.throws(() => encodeFreshnessActionValue("not_owner", {
    workspaceId,
    questionKey,
    requesterUserId,
    issuedAt,
    nonce,
  }, signingSecret), /requires an authenticated owner/iu);

  const valid = JSON.parse(encodeFreshnessActionValue("dismiss", {
    workspaceId,
    questionKey,
    requesterUserId,
    issuedAt,
    nonce,
  }, signingSecret)) as Record<string, unknown>;
  assert.throws(() => parseFreshnessActionValue(
    FRESHNESS_ACTION_IDS.dismiss,
    JSON.stringify({ ...valid, messageBody: "must not be accepted" }),
    { signingSecret, workspaceId, now },
  ));
});

test("question keys are one-way, versioned, and presentation-canonical", () => {
  assert.match(questionKey, /^q1:[a-f0-9]{64}$/u);
  assert.equal(
    questionKeyFor("  WHAT is our current production deployment process!!!  "),
    questionKey,
  );
  assert.doesNotMatch(questionKey, /production/iu);
});

test("owner selection uses a compact signed workspace-bound block context", () => {
  const blockId = ownerSelectBlockId({
    workspaceId,
    questionKey,
    requesterUserId,
    issuedAt,
    nonce,
  }, signingSecret);
  assert.ok(blockId.length < 255);
  assert.deepEqual(readOwnerSelectContext(blockId, {
    signingSecret,
    workspaceId,
    now,
  }), {
    workspaceId,
    questionKey,
    requesterUserId,
    issuedAt,
    expiresAt: issuedAt + 24 * 60 * 60,
  });
  assert.equal(validateSelectedOwnerUserId(ownerUserId), ownerUserId);
  assert.equal(OWNER_SELECT_ACTION_ID, "knowledge_expiry_choose_owner");

  const final = blockId.at(-1)!;
  const tampered = `${blockId.slice(0, -1)}${final === "A" ? "B" : "A"}`;
  assert.throws(() => readOwnerSelectContext(tampered, {
    signingSecret,
    workspaceId,
    now,
  }), /signature/iu);
  assert.throws(() => readOwnerSelectContext(blockId, {
    signingSecret,
    workspaceId: "TOTHERWORKSPACE",
    now,
  }), /signature/iu);
  assert.throws(() => readOwnerSelectContext(blockId, {
    signingSecret,
    workspaceId,
    now: (issuedAt + 24 * 60 * 60 + 1) * 1_000,
  }), /expired/iu);
});

test("owner-selection block stays within Slack limit for maximum accepted IDs", () => {
  const blockId = ownerSelectBlockId({
    workspaceId: `T${"A".repeat(63)}`,
    questionKey,
    requesterUserId: `U${"B".repeat(63)}`,
    issuedAt,
    nonce,
  }, signingSecret);
  assert.ok(blockId.length <= 255);
  assert.throws(() => validateSelectedOwnerUserId("../../not-a-user"));
});
