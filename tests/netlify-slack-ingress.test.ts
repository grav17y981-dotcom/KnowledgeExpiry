import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { handleSlackIngress } from "../src/platform/netlify-slack-ingress.js";
import { verifySignedInternalSlackEnvelope } from "../src/platform/internal-slack-envelope.js";

const signingSecret = "test-slack-signing-secret";
const backgroundSecret = "test-background-secret-at-least-32-characters";
const now = 1_800_000_000_000;
const timestamp = String(now / 1_000);

function slackSignature(rawBody: string): string {
  return `v0=${createHmac("sha256", signingSecret)
    .update(`v0:${timestamp}:${rawBody}`)
    .digest("hex")}`;
}

function slackRequest(rawBody: string, contentType = "application/json"): Request {
  return new Request("https://knowledge-expiry.netlify.app/slack/events", {
    method: "POST",
    headers: {
      "content-type": contentType,
      "x-slack-request-timestamp": timestamp,
      "x-slack-signature": slackSignature(rawBody),
      "x-slack-retry-num": "1",
      "x-slack-retry-reason": "http_timeout",
    },
    body: rawBody,
  });
}

test("Netlify ingress verifies and queues an event before acknowledging Slack", async () => {
  const rawBody = JSON.stringify({
    type: "event_callback",
    team_id: "T123",
    event_id: "Ev123",
    event: { type: "message", text: "Is this current?" },
  });
  let queued = false;
  const fetchStub: typeof fetch = async (input, init) => {
    queued = true;
    assert.equal(String(input), "https://knowledge-expiry.netlify.app/internal/slack-background");
    assert.equal(init?.method, "POST");
    const signedEnvelope = JSON.parse(String(init?.body)) as unknown;
    const verified = await verifySignedInternalSlackEnvelope({
      secret: backgroundSecret,
      signedEnvelope,
      nowMilliseconds: now,
    });
    assert.equal(verified.ok, true);
    if (verified.ok) {
      assert.equal(verified.envelope.rawBody, rawBody);
      assert.equal(verified.envelope.contentType, "application/json");
      assert.deepEqual(verified.envelope.originalRetryHeaders, {
        "x-slack-retry-num": "1",
        "x-slack-retry-reason": "http_timeout",
      });
    }
    return new Response("", { status: 202 });
  };

  const result = await handleSlackIngress(slackRequest(rawBody), {
    signingSecret,
    backgroundSecret,
    fetch: fetchStub,
    now: () => now,
  });

  assert.equal(queued, true);
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("cache-control"), "no-store");
  assert.equal(await result.text(), "");
});

test("Netlify ingress supports signed form-encoded block actions", async () => {
  const action = {
    type: "block_actions",
    team: { id: "T123" },
    user: { id: "U123" },
    actions: [{ action_id: "knowledge_expiry_mark_superseded", action_ts: "1.2" }],
  };
  const rawBody = new URLSearchParams({ payload: JSON.stringify(action) }).toString();
  let calls = 0;
  const result = await handleSlackIngress(
    slackRequest(rawBody, "application/x-www-form-urlencoded"),
    {
      signingSecret,
      backgroundSecret,
      now: () => now,
      fetch: async () => {
        calls += 1;
        return new Response("", { status: 202 });
      },
    },
  );

  assert.equal(result.status, 200);
  assert.equal(calls, 1);
});

test("Netlify ingress handles URL verification synchronously without queueing", async () => {
  const rawBody = JSON.stringify({ type: "url_verification", challenge: "challenge-value" });
  let calls = 0;
  const result = await handleSlackIngress(slackRequest(rawBody), {
    signingSecret,
    backgroundSecret,
    now: () => now,
    fetch: async () => {
      calls += 1;
      return new Response("", { status: 202 });
    },
  });

  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { challenge: "challenge-value" });
  assert.equal(calls, 0);
});

test("Netlify ingress rejects invalid signatures and unsupported payloads", async () => {
  const body = JSON.stringify({ type: "event_callback" });
  const invalid = new Request("https://knowledge-expiry.netlify.app/slack/events", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-slack-request-timestamp": timestamp,
      "x-slack-signature": "v0=invalid",
    },
    body,
  });
  let calls = 0;
  const dependencies = {
    signingSecret,
    backgroundSecret,
    now: () => now,
    fetch: async () => {
      calls += 1;
      return new Response("", { status: 202 });
    },
  };

  assert.equal((await handleSlackIngress(invalid, dependencies)).status, 401);
  const unsupportedBody = JSON.stringify({ type: "view_submission" });
  assert.equal(
    (await handleSlackIngress(slackRequest(unsupportedBody), dependencies)).status,
    400,
  );
  assert.equal(calls, 0);
});

test("Netlify ingress rejects a signed envelope that expands beyond the queue limit", async () => {
  const emptyBody = JSON.stringify({
    type: "event_callback",
    team_id: "T123",
    event_id: "EvLarge",
    event: { type: "message", text: "" },
  });
  const availableRawBytes = 128 * 1024 - Buffer.byteLength(emptyBody);
  const rawBody = JSON.stringify({
    type: "event_callback",
    team_id: "T123",
    event_id: "EvLarge",
    event: { type: "message", text: "\\".repeat(Math.floor(availableRawBytes / 2)) },
  });
  assert.ok(Buffer.byteLength(rawBody) <= 128 * 1024);
  let calls = 0;

  const result = await handleSlackIngress(slackRequest(rawBody), {
    signingSecret,
    backgroundSecret,
    now: () => now,
    fetch: async () => {
      calls += 1;
      return new Response("", { status: 202 });
    },
  });

  assert.equal(result.status, 413);
  assert.equal(calls, 0);
});

test("Netlify ingress returns a retryable failure when the queue handoff fails", async () => {
  const body = JSON.stringify({ type: "event_callback", event_id: "Ev123", event: {} });
  const unavailable = await handleSlackIngress(slackRequest(body), {
    signingSecret,
    backgroundSecret,
    now: () => now,
    fetch: async () => new Response("", { status: 500 }),
  });
  const networkFailure = await handleSlackIngress(slackRequest(body), {
    signingSecret,
    backgroundSecret,
    now: () => now,
    fetch: async () => { throw new Error("network unavailable"); },
  });

  assert.equal(unavailable.status, 503);
  assert.equal(networkFailure.status, 503);
});

test("Netlify ingress bounds a stalled queue handoff below Slack's deadline", async () => {
  const body = JSON.stringify({ type: "event_callback", event_id: "EvTimeout", event: {} });
  const startedAt = Date.now();
  const result = await handleSlackIngress(slackRequest(body), {
    signingSecret,
    backgroundSecret,
    now: () => now,
    handoffTimeoutMilliseconds: 10,
    fetch: async (_input, init) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    }),
  });

  assert.equal(result.status, 503);
  assert.ok(Date.now() - startedAt < 500);
});
