import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import {
  getSlackUrlVerificationChallenge,
  isSlackUrlVerificationPayload,
  parseSlackRequestPayload,
  SlackRequestParseError,
  verifySlackRequestSignature,
} from "../src/platform/slack-request.js";

const signingSecret = "test-signing-secret";
const nowMilliseconds = 1_800_000_000_000;
const timestamp = String(nowMilliseconds / 1000);

function slackSignature(rawBody: string, requestTimestamp = timestamp): string {
  return `v0=${createHmac("sha256", signingSecret)
    .update(`v0:${requestTimestamp}:${rawBody}`)
    .digest("hex")}`;
}

test("verifies a Slack signature over the exact raw body", async () => {
  const rawBody = JSON.stringify({ type: "event_callback", event: { text: "hello" } });
  assert.deepEqual(
    await verifySlackRequestSignature({
      signingSecret,
      rawBody,
      signature: slackSignature(rawBody),
      timestamp,
      nowMilliseconds,
    }),
    { ok: true },
  );

  assert.deepEqual(
    await verifySlackRequestSignature({
      signingSecret,
      rawBody: `${rawBody} `,
      signature: slackSignature(rawBody),
      timestamp,
      nowMilliseconds,
    }),
    { ok: false, reason: "invalid_signature" },
  );
});

test("rejects stale, future, malformed, missing, and unknown-version signatures", async () => {
  const body = "{}";
  const cases = [
    {
      timestamp: String(Number(timestamp) - 301),
      signature: slackSignature(body, String(Number(timestamp) - 301)),
      reason: "timestamp_outside_tolerance",
    },
    {
      timestamp: String(Number(timestamp) + 301),
      signature: slackSignature(body, String(Number(timestamp) + 301)),
      reason: "timestamp_outside_tolerance",
    },
    { timestamp: "not-a-time", signature: slackSignature(body), reason: "invalid_timestamp" },
    { timestamp, signature: undefined, reason: "missing_headers" },
    { timestamp, signature: `v1=${"0".repeat(64)}`, reason: "unsupported_signature_version" },
  ] as const;

  for (const item of cases) {
    assert.deepEqual(
      await verifySlackRequestSignature({
        signingSecret,
        rawBody: body,
        signature: item.signature,
        timestamp: item.timestamp,
        nowMilliseconds,
      }),
      { ok: false, reason: item.reason },
    );
  }
});

test("accepts timestamps exactly at the configured freshness boundary", async () => {
  const body = "{}";
  const boundaryTimestamp = String(Number(timestamp) - 300);
  assert.deepEqual(
    await verifySlackRequestSignature({
      signingSecret,
      rawBody: body,
      signature: slackSignature(body, boundaryTimestamp),
      timestamp: boundaryTimestamp,
      nowMilliseconds,
    }),
    { ok: true },
  );
});

test("parses JSON event bodies without changing payload data", () => {
  assert.deepEqual(
    parseSlackRequestPayload('{"type":"event_callback","event":{"text":"a+b"}}', "application/json; charset=utf-8"),
    { type: "event_callback", event: { text: "a+b" } },
  );
});

test("parses form-encoded interaction payloads and slash command fields", () => {
  const interaction = { type: "block_actions", actions: [{ action_id: "verify" }] };
  assert.deepEqual(
    parseSlackRequestPayload(
      new URLSearchParams({ payload: JSON.stringify(interaction) }).toString(),
      "application/x-www-form-urlencoded",
    ),
    interaction,
  );
  assert.deepEqual(
    parseSlackRequestPayload(
      new URLSearchParams({ command: "/expiry", text: "deploy prod" }).toString(),
      "application/x-www-form-urlencoded; charset=UTF-8",
    ),
    { command: "/expiry", text: "deploy prod" },
  );
});

test("rejects unsupported, malformed, non-object, and ambiguous bodies", () => {
  const cases: Array<[string, string, string]> = [
    ["{}", "text/plain", "unsupported_content_type"],
    ["{", "application/json", "invalid_json"],
    ["[]", "application/json", "payload_must_be_an_object"],
    ["payload=%7B%7D&payload=%7B%7D", "application/x-www-form-urlencoded", "duplicate_form_field"],
    ["text=one&text=two", "application/x-www-form-urlencoded", "duplicate_form_field"],
  ];
  for (const [body, contentType, code] of cases) {
    assert.throws(
      () => parseSlackRequestPayload(body, contentType),
      (error: unknown) => error instanceof SlackRequestParseError && error.code === code,
    );
  }
});

test("detects URL verification only when a string challenge is present", () => {
  const verification = { type: "url_verification", challenge: "challenge-value" };
  assert.equal(isSlackUrlVerificationPayload(verification), true);
  assert.equal(getSlackUrlVerificationChallenge(verification), "challenge-value");
  assert.equal(getSlackUrlVerificationChallenge({ type: "url_verification" }), undefined);
  assert.equal(getSlackUrlVerificationChallenge({ type: "event_callback", challenge: "ignore" }), undefined);
});
