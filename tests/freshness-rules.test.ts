import assert from "node:assert/strict";
import test from "node:test";
import { evaluateFreshness } from "../src/services/freshness-rules.js";
import type { SlackEvidence } from "../src/types.js";

const oldHeroku: SlackEvidence = {
  id: "C1:1700000000.000001",
  channelId: "C1",
  messageTs: "1700000000.000001",
  authorUserId: "U-HEROKU",
  text: "Production deployments are handled through Heroku.",
  sourceType: "message",
};

const newerVercel: SlackEvidence = {
  id: "C1:1710000000.000001",
  channelId: "C1",
  messageTs: "1710000000.000001",
  authorUserId: "U-VERCEL",
  text: "Starting today, production is deployed through Vercel. The Heroku pipeline has been retired.",
  sourceType: "message",
};

test("detects explicit supersession", () => {
  const result = evaluateFreshness("What is our deployment process?", [oldHeroku, newerVercel]);

  assert.equal(result.status, "superseded");
  assert.match(result.reason, /explicitly/i);
});

test("does not mark content superseded because it is old", () => {
  const result = evaluateFreshness("Is this current?", [oldHeroku]);

  assert.equal(result.status, "needs_review");
});

test("keeps terse one-topic guidance when no stronger topic match exists", () => {
  const terse = { ...oldHeroku, text: "Deploy through Heroku." };
  const result = evaluateFreshness("What is our current production deployment process?", [terse]);

  assert.equal(result.status, "needs_review");
  assert.equal(result.originalGuidance, terse.text);
});

test("returns insufficient evidence for an empty search", () => {
  assert.equal(evaluateFreshness("Is this current?", []).status, "insufficient_evidence");
});

test("ignores a channel-join message before valid guidance when selecting the original source", () => {
  const result = evaluateFreshness("What is our current production deployment process?", [
    {
      id: "C1:1690000000.000001",
      channelId: "C1",
      messageTs: "1690000000.000001",
      authorUserId: "U-JOIN",
      messageSubtype: "channel_join",
      text: "<@U-JOIN> has joined the channel",
      sourceType: "message",
    },
    oldHeroku,
    newerVercel,
  ]);

  assert.equal(result.status, "superseded");
  assert.equal(result.originalGuidance, oldHeroku.text);
  assert.equal(result.evidence[0]?.sourceId, oldHeroku.id);
});

test("uses authorless Slack context as replacement evidence but not as the original source", () => {
  const contextReplacement: SlackEvidence = {
    id: "C1:1710000000.000001",
    channelId: "C1",
    messageTs: "1710000000.000001",
    text: "Starting today, production is deployed through Vercel. The Heroku pipeline has been retired.",
    sourceType: "message",
  };
  const result = evaluateFreshness("What is our current production deployment process?", [oldHeroku, contextReplacement]);

  assert.equal(result.status, "superseded");
  assert.equal(result.originalGuidance, oldHeroku.text);
  assert.equal(result.currentGuidance, contextReplacement.text);
  assert.equal(result.evidence[1]?.sourceId, contextReplacement.id);
});

test("ignores text-only join context and keeps valid old guidance as needs review", () => {
  const result = evaluateFreshness("Is the Heroku deployment instruction still current?", [
    {
      id: "C1:1690000000.000001",
      channelId: "C1",
      messageTs: "1690000000.000001",
      authorUserId: "U-JOIN",
      text: "<@U-JOIN> has joined the channel",
      sourceType: "message",
    },
    oldHeroku,
  ]);

  assert.equal(result.status, "needs_review");
  assert.equal(result.originalGuidance, oldHeroku.text);
});

test("excludes multiple administrative messages before selecting substantive guidance", () => {
  const result = evaluateFreshness("What is our current production deployment process?", [
    {
      id: "C1:1680000000.000001",
      channelId: "C1",
      messageTs: "1680000000.000001",
      authorUserId: "U1",
      messageSubtype: "channel_leave",
      text: "<@U1> has left the channel",
      sourceType: "message",
    },
    {
      id: "C1:1680000001.000001",
      channelId: "C1",
      messageTs: "1680000001.000001",
      authorUserId: "U2",
      messageSubtype: "channel_name",
      text: "<@U2> renamed this channel",
      sourceType: "message",
    },
    {
      id: "C1:1680000002.000001",
      channelId: "C1",
      messageTs: "1680000002.000001",
      authorUserId: "U3",
      isAuthorBot: true,
      text: "KnowledgeExpiry was added to this channel",
      sourceType: "message",
    },
    oldHeroku,
  ]);

  assert.equal(result.status, "needs_review");
  assert.equal(result.originalGuidance, oldHeroku.text);
  assert.deepEqual(result.evidence.map((item) => item.sourceId), [oldHeroku.id]);
});

test("does not cite empty or non-substantive evidence as guidance", () => {
  const result = evaluateFreshness("What is our deployment process?", [
    {
      id: "C1:1700000000.000001",
      channelId: "C1",
      messageTs: "1700000000.000001",
      authorUserId: "U1",
      text: "Thanks!",
      sourceType: "message",
    },
    {
      id: "C1:1700000001.000001",
      channelId: "C1",
      messageTs: "1700000001.000001",
      authorUserId: "U2",
      text: "   ",
      sourceType: "message",
    },
  ]);

  assert.equal(result.status, "insufficient_evidence");
  assert.equal(result.evidence.length, 0);
  assert.equal(result.originalGuidance, undefined);
});

test("detects a direct tool contradiction without explicit replacement language", () => {
  const result = evaluateFreshness("How do we deploy production?", [
    {
      ...oldHeroku,
      text: "Deploy production through Heroku.",
    },
    {
      ...newerVercel,
      text: "Deploy production through Vercel.",
    },
  ]);

  assert.equal(result.status, "likely_outdated");
  assert.match(result.reason, /different tool or service/i);
  assert.deepEqual(result.evidence.map(({ role }) => role), ["original", "contradicting"]);
});

test("does not supersede deployment guidance with an unrelated production announcement", () => {
  const unrelated: SlackEvidence = {
    ...newerVercel,
    id: "C1:1710000000.000060",
    text: "Starting today, production support tickets use Zendesk.",
  };
  const result = evaluateFreshness("What is our current production deployment process?", [
    oldHeroku,
    unrelated,
  ]);

  assert.equal(result.status, "needs_review");
  assert.deepEqual(result.evidence.map(({ sourceId }) => sourceId), [oldHeroku.id]);
});

test("does not treat production monitoring as a deployment tool contradiction", () => {
  const unrelated: SlackEvidence = {
    ...newerVercel,
    id: "C1:1710000000.000061",
    text: "Production monitoring is handled via Datadog.",
  };
  const result = evaluateFreshness("What is our current production deployment process?", [
    oldHeroku,
    unrelated,
  ]);

  assert.equal(result.status, "needs_review");
  assert.deepEqual(result.evidence.map(({ sourceId }) => sourceId), [oldHeroku.id]);
});

test("does not treat unrelated production ownership as a deployment ownership change", () => {
  const unrelated: SlackEvidence = {
    ...newerVercel,
    id: "C1:1710000000.000062",
    text: "Priya is responsible for production incident reviews.",
  };
  const result = evaluateFreshness("What is our current production deployment process?", [
    oldHeroku,
    unrelated,
  ]);

  assert.equal(result.status, "needs_review");
  assert.deepEqual(result.evidence.map(({ sourceId }) => sourceId), [oldHeroku.id]);
});

test("does not treat a current-sounding message about a different tool as confirmation", () => {
  const result = evaluateFreshness("How do we deploy production?", [
    oldHeroku,
    {
      ...newerVercel,
      text: "Production is deployed through Vercel. Vercel remains the correct production service.",
    },
  ]);

  assert.equal(result.status, "likely_outdated");
  assert.match(result.reason, /different tool or service/i);
  assert.deepEqual(result.evidence.map(({ role }) => role), ["original", "contradicting"]);
});

test("uses the latest decisive signal when a later confirmation reverses a replacement", () => {
  const latestHerokuConfirmation: SlackEvidence = {
    id: "C1:1720000000.000001",
    channelId: "C1",
    messageTs: "1720000000.000001",
    authorUserId: "U-HEROKU-OWNER",
    text: "After review, production is deployed through Heroku and remains the correct production service.",
    sourceType: "message",
  };
  const result = evaluateFreshness("How do we deploy production?", [
    oldHeroku,
    newerVercel,
    latestHerokuConfirmation,
  ]);

  assert.equal(result.status, "likely_current");
  assert.equal(result.currentGuidance, latestHerokuConfirmation.text);
  assert.equal(result.evidence[1]?.sourceId, latestHerokuConfirmation.id);
  assert.equal(result.evidence[1]?.role, "supporting");
});

test("requires a concrete shared entity before accepting current-confirmation language", () => {
  const oldNetwork: SlackEvidence = {
    id: "C1:1700000000.000040",
    channelId: "C1",
    messageTs: "1700000000.000040",
    authorUserId: "U-NETWORK",
    text: "The Company-Secure Wi-Fi network is required for office access.",
    sourceType: "message",
  };
  const differentNetwork: SlackEvidence = {
    id: "C1:1710000000.000040",
    channelId: "C1",
    messageTs: "1710000000.000040",
    authorUserId: "U-NETWORK-2",
    text: "GuestNet remains the correct employee Wi-Fi network.",
    sourceType: "message",
  };
  const result = evaluateFreshness("Which Wi-Fi network should employees use?", [oldNetwork, differentNetwork]);

  assert.equal(result.status, "needs_review");
  assert.doesNotMatch(result.reason, /explicitly confirms/i);
});

test("accepts current-confirmation language for the same named entity", () => {
  const oldNetwork: SlackEvidence = {
    id: "C1:1700000000.000050",
    channelId: "C1",
    messageTs: "1700000000.000050",
    authorUserId: "U-NETWORK",
    text: "The Company-Secure Wi-Fi network is required for office access.",
    sourceType: "message",
  };
  const confirmation: SlackEvidence = {
    id: "C1:1710000000.000050",
    channelId: "C1",
    messageTs: "1710000000.000050",
    authorUserId: "U-NETWORK-OWNER",
    text: "Company-Secure remains the correct Wi-Fi network for employees. No changes are planned.",
    sourceType: "message",
  };
  const result = evaluateFreshness("Which Wi-Fi network should employees use?", [oldNetwork, confirmation]);

  assert.equal(result.status, "likely_current");
  assert.equal(result.evidence[1]?.sourceId, confirmation.id);
});

test("detects a direct version contradiction", () => {
  const result = evaluateFreshness("Which API version is used for vendor onboarding?", [
    {
      id: "C1:1700000000.000010",
      channelId: "C1",
      messageTs: "1700000000.000010",
      authorUserId: "U1",
      text: "Use API version 1 for vendor onboarding.",
      sourceType: "message",
    },
    {
      id: "C1:1710000000.000010",
      channelId: "C1",
      messageTs: "1710000000.000010",
      authorUserId: "U2",
      text: "Use API version 2 for vendor onboarding.",
      sourceType: "message",
    },
  ]);

  assert.equal(result.status, "likely_outdated");
  assert.match(result.reason, /different version/i);
});

test("resolves a named owner without assigning the announcement author's Slack ID", () => {
  const result = evaluateFreshness("Who currently approves purchase requests?", [
    {
      id: "C1:1700000000.000020",
      channelId: "C1",
      messageTs: "1700000000.000020",
      authorUserId: "U-JORDAN",
      text: "Jordan approves purchase requests.",
      sourceType: "message",
    },
    {
      id: "C1:1710000000.000020",
      channelId: "C1",
      messageTs: "1710000000.000020",
      authorUserId: "U-ANNOUNCER",
      text: "Since Jordan moved to another department, Priya now owns purchase approvals.",
      sourceType: "message",
    },
  ]);

  assert.equal(result.status, "likely_outdated");
  assert.equal(result.suggestedOwnerName, "Priya");
  assert.equal(result.suggestedOwnerUserId, undefined);
});

test("uses an explicitly mentioned owner Slack ID when the ownership claim supports it", () => {
  const result = evaluateFreshness("Who currently approves purchase requests?", [
    {
      id: "C1:1700000000.000030",
      channelId: "C1",
      messageTs: "1700000000.000030",
      authorUserId: "U-JORDAN",
      text: "Jordan approves purchase requests.",
      sourceType: "message",
    },
    {
      id: "C1:1710000000.000030",
      channelId: "C1",
      messageTs: "1710000000.000030",
      authorUserId: "U-ANNOUNCER",
      text: "<@U0PRIYA123> now owns purchase approvals.",
      sourceType: "message",
    },
  ]);

  assert.equal(result.status, "likely_outdated");
  assert.equal(result.suggestedOwnerUserId, "U0PRIYA123");
  assert.equal(result.suggestedOwnerName, undefined);
});

test("keeps the selected human original aligned with the original source role", () => {
  const authorlessContext: SlackEvidence = {
    id: "C1:1690000000.000001",
    channelId: "C1",
    messageTs: "1690000000.000001",
    text: "Production deployment guidance was discussed previously.",
    sourceType: "message",
  };
  const result = evaluateFreshness("What is our production deployment process?", [authorlessContext, oldHeroku]);

  assert.equal(result.status, "needs_review");
  assert.equal(result.originalGuidance, oldHeroku.text);
  assert.deepEqual(result.evidence[0], { sourceId: oldHeroku.id, role: "original" });
  assert.deepEqual(result.evidence[1], { sourceId: authorlessContext.id, role: "supporting" });
});
