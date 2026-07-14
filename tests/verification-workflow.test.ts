import assert from "node:assert/strict";
import test from "node:test";
import {
  applyPersistedVerification,
  createVerificationSaveInput,
  isAuthorizedForAction,
  verificationStatusForAction,
} from "../src/services/verification-workflow.js";
import { createQuestionKey, type VerificationRecord } from "../src/services/verification-store.js";
import type { FreshnessResult, SlackEvidence } from "../src/types.js";

const question = "What is our deployment process?";
const questionKey = createQuestionKey(question);
const evidence: SlackEvidence[] = [{
  id: "C-ENG:1",
  channelId: "C-ENG",
  messageTs: "1",
  permalink: "https://example.slack.com/archives/C-ENG/p1",
  authorUserId: "U-OWNER",
  text: "Synthetic deployment guidance.",
  sourceType: "message",
}];
const result: FreshnessResult = {
  topic: question,
  status: "needs_review",
  confidence: 0.45,
  originalGuidance: evidence[0]!.text,
  reason: "An owner should review it.",
  suggestedOwnerUserId: "U-OWNER",
  evidence: [{ sourceId: evidence[0]!.id, role: "original" }],
};
const record: VerificationRecord = {
  workspaceId: "T-WORKSPACE",
  questionKey,
  status: "verified_current",
  verifierUserId: "U-OWNER",
  verifiedAt: "2026-07-13T21:00:00.000Z",
};

test("authorizes only requester and signed owner identities", () => {
  const context = { requesterUserId: "U-REQUESTER", ownerUserId: "U-OWNER" };
  assert.equal(isAuthorizedForAction("U-REQUESTER", "request_confirmation", context), true);
  assert.equal(isAuthorizedForAction("U-OWNER", "request_confirmation", context), false);
  assert.equal(isAuthorizedForAction("U-OWNER", "mark_superseded", context), true);
  assert.equal(isAuthorizedForAction("U-REQUESTER", "mark_superseded", context), true);
  assert.equal(isAuthorizedForAction("U-OTHER", "mark_superseded", context), false);
  assert.equal(isAuthorizedForAction("U-OWNER", "not_owner", context), true);
  assert.equal(isAuthorizedForAction("U-REQUESTER", "not_owner", context), false);
});

test("maps a human action to a decision-only save input", () => {
  const status = verificationStatusForAction("mark_still_current");
  assert.equal(status, "verified_current");
  assert.deepEqual(createVerificationSaveInput({
    workspaceId: "T-WORKSPACE",
    questionKey,
  }, status!, "U-OWNER"), {
    workspaceId: "T-WORKSPACE",
    questionKey,
    status: "verified_current",
    verifierUserId: "U-OWNER",
  });
  assert.equal(verificationStatusForAction("dismiss"), undefined);
});

test("reapplies a decision using only currently retrieved Slack evidence", () => {
  const applied = applyPersistedVerification(result, evidence, record);
  assert.equal(applied.result.status, "verified_current");
  assert.equal(applied.result.confidence, 1);
  assert.equal(applied.verification?.verifierUserId, "U-OWNER");
  assert.equal(applied.result.originalGuidance, evidence[0]!.text);
  assert.deepEqual(applied.evidence, evidence);
  assert.deepEqual(applied.result.evidence, result.evidence);
});

test("never fabricates sources or guidance when current search has none", () => {
  const emptyResult: FreshnessResult = {
    topic: question,
    status: "insufficient_evidence",
    confidence: 0.05,
    reason: "No current evidence was found.",
    evidence: [],
  };
  const applied = applyPersistedVerification(emptyResult, [], {
    ...record,
    status: "superseded",
  });
  assert.equal(applied.result.status, "superseded");
  assert.deepEqual(applied.result.evidence, []);
  assert.deepEqual(applied.evidence, []);
  assert.equal(applied.result.originalGuidance, undefined);
  assert.equal(applied.result.currentGuidance, undefined);
});

test("does not let an older verification override newer cited evidence", () => {
  const replacement: SlackEvidence = {
    id: "C-ENG:1783981800.000001",
    channelId: "C-ENG",
    messageTs: "1783981800.000001",
    authorUserId: "U-NEW-OWNER",
    text: "Starting now, use the synthetic replacement process instead.",
    sourceType: "message",
  };
  const liveResult: FreshnessResult = {
    topic: question,
    status: "superseded",
    confidence: 0.91,
    reason: "A newer Slack message replaces the earlier guidance.",
    originalGuidance: evidence[0]!.text,
    currentGuidance: replacement.text,
    evidence: [
      { sourceId: evidence[0]!.id, role: "original" },
      { sourceId: replacement.id, role: "replacement" },
    ],
  };
  const applied = applyPersistedVerification(liveResult, [...evidence, replacement], record);
  assert.equal(applied.result.status, "superseded");
  assert.equal(applied.verification, undefined);
  assert.match(applied.notice ?? "", /newer or conflicting/iu);
});

test("conflicting live direction wins even when its source predates verification", () => {
  const liveResult: FreshnessResult = {
    ...result,
    status: "superseded",
    confidence: 0.91,
  };
  const applied = applyPersistedVerification(liveResult, evidence, record);
  assert.equal(applied.result.status, "superseded");
  assert.equal(applied.verification, undefined);
  assert.match(applied.notice ?? "", /conflicting/iu);
});
