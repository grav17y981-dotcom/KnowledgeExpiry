import assert from "node:assert/strict";
import test from "node:test";
import { handleSlackBackgroundGate } from "../src/platform/netlify-background-gate.js";
import { createSignedInternalSlackEnvelope } from "../src/platform/internal-slack-envelope.js";

const backgroundSecret = "test-background-secret-at-least-32-characters";
const now = 1_800_000_000_000;

test("background gate forwards only an internally signed envelope", async () => {
  const signed = await createSignedInternalSlackEnvelope({
    secret: backgroundSecret,
    issuedAt: now,
    nonce: "0123456789abcdef0123456789abcdef",
    rawBody: '{"type":"event_callback"}',
    contentType: "application/json",
  });
  const serialized = JSON.stringify(signed);
  let forwardedBody: string | undefined;
  const result = await handleSlackBackgroundGate(
    new Request("https://knowledge-expiry.netlify.app/internal/slack-background", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: serialized,
    }),
    {
      next: async (request) => {
        forwardedBody = await request.text();
        return new Response("", { status: 202 });
      },
    },
    { backgroundSecret, now: () => now },
  );

  assert.equal(result.status, 202);
  assert.equal(forwardedBody, serialized);
});

test("background gate rejects tampering before the queued function", async () => {
  const signed = await createSignedInternalSlackEnvelope({
    secret: backgroundSecret,
    issuedAt: now,
    nonce: "0123456789abcdef0123456789abcdef",
    rawBody: '{"type":"event_callback"}',
    contentType: "application/json",
  });
  const tampered = {
    ...signed,
    envelope: { ...signed.envelope, rawBody: '{"type":"block_actions"}' },
  };
  let nextCalls = 0;
  const result = await handleSlackBackgroundGate(
    new Request("https://knowledge-expiry.netlify.app/internal/slack-background", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(tampered),
    }),
    {
      next: async () => {
        nextCalls += 1;
        return new Response("", { status: 202 });
      },
    },
    { backgroundSecret, now: () => now },
  );

  assert.equal(result.status, 401);
  assert.equal(nextCalls, 0);
});
