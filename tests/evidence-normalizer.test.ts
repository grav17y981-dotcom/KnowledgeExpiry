import assert from "node:assert/strict";
import test from "node:test";
import { normalizeEvidence } from "../src/services/evidence-normalizer.js";

test("normalizes and deduplicates RTS message results", () => {
  const evidence = normalizeEvidence([
    { channel_id: "C1", message_ts: "1710000000.000001", content: "Use Vercel", permalink: "https://example.test/1" },
    { channel_id: "C1", message_ts: "1710000000.000001", content: "Use Vercel" },
  ], "deployment");

  assert.equal(evidence.length, 1);
  assert.equal(evidence[0]?.id, "C1:1710000000.000001");
  assert.equal(evidence[0]?.sourceType, "message");
});

test("includes surrounding RTS context without manufacturing a permalink", () => {
  const evidence = normalizeEvidence([
    {
      channel_id: "C1",
      message_ts: "1710000000.000001",
      content: "Use Heroku",
      context_messages: {
        after: [{ ts: "1710000100.000001", text: "Starting today, use Vercel. Heroku is retired." }],
      },
    },
  ], "deployment");

  assert.equal(evidence.length, 2);
  assert.equal(evidence[1]?.channelId, "C1");
  assert.equal(evidence[1]?.permalink, undefined);
  assert.match(evidence[1]?.text ?? "", /Vercel/);
});

test("preserves Slack system metadata for downstream evidence filtering", () => {
  const evidence = normalizeEvidence([
    {
      channel_id: "C1",
      message_ts: "1710000000.000001",
      content: "A user has joined the channel",
      subtype: "channel_join",
      author_user_id: "U1",
    },
  ], "deployment");

  assert.equal(evidence[0]?.messageSubtype, "channel_join");
  assert.equal(evidence[0]?.isAuthorBot, false);
});
