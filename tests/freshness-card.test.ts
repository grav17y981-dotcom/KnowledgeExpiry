import assert from "node:assert/strict";
import test from "node:test";
import type { Button, KnownBlock } from "@slack/types";
import {
  EVIDENCE_STRENGTH_PRESENTATION,
  STATUS_PRESENTATION,
  buildFreshnessCard,
  buildOwnerReviewCard,
} from "../src/blocks/freshness-card.js";
import {
  FRESHNESS_ACTION_IDS,
  OWNER_SELECT_ACTION_ID,
  parseFreshnessActionValue,
  questionKeyFor,
  readOwnerSelectContext,
} from "../src/schemas/verification-action.js";
import {
  FRESHNESS_STATUSES,
  type FreshnessResult,
  type SlackEvidence,
} from "../src/types.js";

const signingSecret = "test-action-signing-secret";
const workspaceId = "T1234567890";
const requesterUserId = "U0987654321";
const issuedAt = 1_784_000_000;
const now = issuedAt * 1_000;

function sectionText(block: KnownBlock): string {
  return block.type === "section" && "text" in block && block.text ? block.text.text : "";
}

function allRenderedText(blocks: KnownBlock[]): string {
  return blocks.flatMap((block) => {
    if (block.type === "header") return [block.text.text];
    if (block.type === "section") {
      return [sectionText(block), ...(block.fields?.map(({ text }) => text) ?? [])];
    }
    if (block.type === "context") {
      return block.elements.map((element) => "text" in element ? element.text : "");
    }
    return [];
  }).join("\n");
}

function actions(blocks: KnownBlock[]): Button[] {
  const block = blocks.find((candidate) => candidate.type === "actions");
  assert.ok(block && block.type === "actions");
  return block.elements.filter((element): element is Button => element.type === "button");
}

function result(overrides: Partial<FreshnessResult> = {}): FreshnessResult {
  return {
    topic: "What is current?",
    status: "needs_review",
    confidence: 0.45,
    reason: "No confirmed replacement found.",
    evidence: [],
    ...overrides,
  };
}

function actionContext(topic = "What is current?") {
  return {
    workspaceId,
    questionKey: questionKeyFor(topic),
    requesterUserId,
    signingSecret,
    nonce: "abcdefghijk",
    issuedAt,
  };
}

const source: SlackEvidence = {
  id: "C1234567890:1710000000.000001",
  channelId: "C1234567890",
  messageTs: "1710000000.000001",
  authorUserId: "U1234567890",
  text: "Use the current process.",
  sourceType: "message",
};

test("maps every normalized freshness status to visible UI", () => {
  assert.deepEqual(Object.keys(STATUS_PRESENTATION).sort(), [...FRESHNESS_STATUSES].sort());
  assert.deepEqual(Object.keys(EVIDENCE_STRENGTH_PRESENTATION).sort(), [...FRESHNESS_STATUSES].sort());
  for (const status of FRESHNESS_STATUSES) {
    const blocks = buildFreshnessCard(result({ status }), [], { interactionMode: "none" });
    const rendered = allRenderedText(blocks);
    assert.match(rendered, new RegExp(STATUS_PRESENTATION[status].label));
    assert.match(rendered, new RegExp(STATUS_PRESENTATION[status].emoji));
    assert.match(rendered, new RegExp(EVIDENCE_STRENGTH_PRESENTATION[status]));
    assert.match(rendered, /heuristic, not a probability/i);
    assert.doesNotMatch(rendered, /Confidence:|\d+%/);
  }
});

test("rejects a result that cites evidence which was not retrieved", () => {
  assert.throws(
    () => buildFreshnessCard(result({
      evidence: [{ sourceId: "C9999999999:1710000000.999999", role: "original" }],
    }), [source]),
    /unknown evidence ID/i,
  );
});

test("rejects a suggested owner that is not the cited author or explicitly mentioned", () => {
  assert.throws(
    () => buildFreshnessCard(result({
      suggestedOwnerUserId: "UATTACKER123",
      evidence: [{ sourceId: source.id, role: "original" }],
    }), [source]),
    /not backed by cited Slack evidence/i,
  );
});

test("accepts an owner explicitly mentioned by cited evidence", () => {
  const mentionedOwnerSource = { ...source, text: "Ask <@UOWNER12345> to confirm this process." };
  const rendered = allRenderedText(buildFreshnessCard(result({
    suggestedOwnerUserId: "UOWNER12345",
    evidence: [{ sourceId: source.id, role: "original" }],
  }), [mentionedOwnerSource], { interactionMode: "none" }));
  assert.match(rendered, /<@UOWNER12345>/);
});

test("shows channel and timestamp metadata when a source has no safe permalink", () => {
  const blocks = buildFreshnessCard(result({
    evidence: [{ sourceId: source.id, role: "original" }],
  }), [{ ...source, permalink: "javascript:alert(1)" }], { interactionMode: "none" });
  const rendered = allRenderedText(blocks);

  assert.match(rendered, /original: Use the current process\./);
  assert.match(rendered, /<#C1234567890>/);
  assert.match(rendered, /<!date\^1710000000\^/);
  assert.doesNotMatch(rendered, /javascript:/);
});

test("shows evidence-backed owner and persisted verification metadata", () => {
  const blocks = buildFreshnessCard(result({
    suggestedOwnerUserId: source.authorUserId,
    evidence: [{ sourceId: source.id, role: "original" }],
  }), [source], {
    interactionMode: "none",
    verification: {
      verifierUserId: "U0987654321",
      verifiedAt: "2026-07-13T16:00:00.000Z",
    },
  });
  const rendered = allRenderedText(blocks);

  assert.match(rendered, /Suggested owner/);
  assert.match(rendered, /<@U1234567890>/);
  assert.match(rendered, /Verified by <@U0987654321>/);
  assert.match(rendered, /<!date\^1783958400\^/);
});

test("falls back to an escaped owner name when no Slack user ID is supported", () => {
  const namedOwner = result() as FreshnessResult & { suggestedOwnerName: string };
  namedOwner.suggestedOwnerName = "Priya <Operations>";
  const rendered = allRenderedText(buildFreshnessCard(namedOwner, [], { interactionMode: "none" }));
  assert.match(rendered, /Priya &lt;Operations&gt;/);
});

test("result actions are short-lived, signed, workspace-bound, and contain no Slack source data", () => {
  const cardResult = result({
    suggestedOwnerUserId: source.authorUserId,
    evidence: [{ sourceId: source.id, role: "original" }],
  });
  const buttons = actions(buildFreshnessCard(cardResult, [source], {
    actionContext: actionContext(),
  }));

  assert.deepEqual(buttons.map(({ action_id }) => action_id), [
    FRESHNESS_ACTION_IDS.request_confirmation,
    FRESHNESS_ACTION_IDS.mark_still_current,
    FRESHNESS_ACTION_IDS.mark_superseded,
    FRESHNESS_ACTION_IDS.mark_obsolete,
    FRESHNESS_ACTION_IDS.dismiss,
  ]);
  for (const button of buttons) {
    const parsed = parseFreshnessActionValue(button.action_id, button.value, {
      signingSecret,
      workspaceId,
      now,
    });
    assert.equal(parsed.questionKey, questionKeyFor(cardResult.topic));
    assert.equal(parsed.requesterUserId, requesterUserId);
    assert.equal(parsed.ownerUserId, source.authorUserId);
    assert.ok((button.value?.length ?? 0) < 2_000);
    assert.doesNotMatch(button.value ?? "", /Use the current process|1710000000|C1234567890|example\.slack\.com/);
  }
});

test("interactive rendering refuses a question key that does not match the displayed question", () => {
  assert.throws(
    () => buildFreshnessCard(result(), [], {
      actionContext: actionContext("A different question"),
    }),
    /does not match the displayed question/i,
  );
});

test("results without an owner use a compact signed owner selector", () => {
  const blocks = buildFreshnessCard(result({
    evidence: [{ sourceId: source.id, role: "original" }],
  }), [source], { actionContext: actionContext() });
  const buttons = actions(blocks);
  assert.equal(buttons[0]?.action_id, FRESHNESS_ACTION_IDS.mark_needs_review);
  assert.ok(!buttons.some(({ action_id }) => action_id === FRESHNESS_ACTION_IDS.request_confirmation));

  const actionBlock = blocks.find((candidate) => candidate.type === "actions");
  assert.ok(actionBlock && actionBlock.type === "actions");
  assert.ok(actionBlock.elements.some((element) => (
    element.type === "users_select" && element.action_id === OWNER_SELECT_ACTION_ID
  )));
  assert.ok((actionBlock.block_id?.length ?? 0) < 255);
  const parsed = readOwnerSelectContext(actionBlock.block_id, { signingSecret, workspaceId, now });
  assert.equal(parsed.questionKey, questionKeyFor("What is current?"));
  assert.equal(parsed.requesterUserId, requesterUserId);
  assert.doesNotMatch(actionBlock.block_id ?? "", /What is current|C1234567890|1710000000/);
});

test("evidence-free results only offer a signed non-persisting dismiss action", () => {
  const blocks = buildFreshnessCard(result(), [], { actionContext: actionContext() });
  const buttons = actions(blocks);
  assert.deepEqual(buttons.map(({ action_id }) => action_id), [FRESHNESS_ACTION_IDS.dismiss]);
  assert.equal(parseFreshnessActionValue(buttons[0]!.action_id, buttons[0]!.value, {
    signingSecret,
    workspaceId,
    now,
  }).action, "dismiss");
  const actionBlock = blocks.find((candidate) => candidate.type === "actions");
  assert.ok(actionBlock && actionBlock.type === "actions");
  assert.ok(!actionBlock.elements.some((element) => element.type === "users_select"));
});

test("owner review forwards only bounded presentation blocks and replaces all controls", () => {
  const original = buildFreshnessCard(result({
    suggestedOwnerUserId: source.authorUserId,
    evidence: [{ sourceId: source.id, role: "original" }],
  }), [source], { actionContext: actionContext() });
  const blocks = buildOwnerReviewCard(original, {
    ...actionContext(),
    ownerUserId: "U2222222222",
  });
  const rendered = allRenderedText(blocks);

  assert.match(rendered, /Knowledge verification request/);
  assert.match(rendered, /What is current\?/);
  assert.match(rendered, /Use the current process\./);
  assert.match(rendered, /Requested by <@U0987654321>/);
  assert.equal(blocks.filter(({ type }) => type === "header").length, 1);
  assert.equal(blocks.filter(({ type }) => type === "actions").length, 1);

  const reviewButtons = actions(blocks);
  assert.deepEqual(reviewButtons.map(({ action_id }) => action_id), [
    FRESHNESS_ACTION_IDS.mark_still_current,
    FRESHNESS_ACTION_IDS.mark_superseded,
    FRESHNESS_ACTION_IDS.mark_obsolete,
    FRESHNESS_ACTION_IDS.mark_needs_review,
    FRESHNESS_ACTION_IDS.not_owner,
  ]);
  for (const button of reviewButtons) {
    const parsed = parseFreshnessActionValue(button.action_id, button.value, {
      signingSecret,
      workspaceId,
      now,
    });
    assert.equal(parsed.ownerUserId, "U2222222222");
    assert.equal(parsed.requesterUserId, requesterUserId);
    assert.doesNotMatch(button.value ?? "", /What is current|Use the current process|C1234567890/);
  }
});

test("owner review rejects missing, unsupported, interactive, and oversized source blocks", () => {
  const options = { ...actionContext(), ownerUserId: "U2222222222" };
  assert.throws(() => buildOwnerReviewCard([], options), /requires source result blocks/i);
  assert.throws(
    () => buildOwnerReviewCard([{ type: "image", image_url: "https://example.com/x" }], options),
    /unsupported block/i,
  );
  assert.throws(
    () => buildOwnerReviewCard([{
      type: "section",
      text: { type: "mrkdwn", text: "Result" },
      accessory: { type: "button", action_id: "unsafe", text: { type: "plain_text", text: "Unsafe" } },
    }], options),
    /interactive accessory/i,
  );
  assert.throws(
    () => buildOwnerReviewCard(Array.from({ length: 46 }, () => ({ type: "divider" })), options),
    /bounded source result blocks/i,
  );
});
