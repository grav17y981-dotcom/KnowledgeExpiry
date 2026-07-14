import assert from "node:assert/strict";
import test from "node:test";
import {
  createSignedInternalSlackEnvelope,
  verifySignedInternalSlackEnvelope,
} from "../src/platform/internal-slack-envelope.js";

const secret = "internal-transport-secret";
const issuedAt = 1_800_000_000_000;
const nonce = "0123456789abcdef0123456789abcdef";

test("creates and verifies a signed internal Slack envelope", async () => {
  const signed = await createSignedInternalSlackEnvelope({
    secret,
    issuedAt,
    nonce,
    rawBody: '{"type":"event_callback"}',
    contentType: "application/json; charset=utf-8",
    originalRetryHeaders: {
      "x-slack-retry-num": "1",
      "x-slack-retry-reason": "http_timeout",
    },
  });

  assert.deepEqual(signed.envelope, {
    version: 1,
    issuedAt,
    nonce,
    rawBody: '{"type":"event_callback"}',
    contentType: "application/json; charset=utf-8",
    originalRetryHeaders: {
      "x-slack-retry-num": "1",
      "x-slack-retry-reason": "http_timeout",
    },
  });
  assert.match(signed.signature, /^v1=[0-9a-f]{64}$/u);
  assert.deepEqual(
    await verifySignedInternalSlackEnvelope({
      secret,
      signedEnvelope: signed,
      nowMilliseconds: issuedAt,
    }),
    { ok: true, envelope: signed.envelope },
  );
});

test("binds the body, content type, timestamp, nonce, and retry headers to the signature", async () => {
  const signed = await createSignedInternalSlackEnvelope({
    secret,
    issuedAt,
    nonce,
    rawBody: "payload=original",
    contentType: "application/x-www-form-urlencoded",
    originalRetryHeaders: { "x-slack-retry-num": "1" },
  });
  const changes = [
    { rawBody: "payload=tampered" },
    { contentType: "application/json" },
    { issuedAt: issuedAt + 1 },
    { nonce: "fedcba9876543210fedcba9876543210" },
    { originalRetryHeaders: { "x-slack-retry-num": "2" } },
  ];

  for (const change of changes) {
    const changed = { ...signed, envelope: { ...signed.envelope, ...change } };
    assert.deepEqual(
      await verifySignedInternalSlackEnvelope({
        secret,
        signedEnvelope: changed,
        nowMilliseconds: issuedAt,
        maxFutureSkewMilliseconds: 10_000,
      }),
      { ok: false, reason: "invalid_signature" },
    );
  }
});

test("rejects envelopes outside the allowed time window", async () => {
  const signed = await createSignedInternalSlackEnvelope({
    secret,
    issuedAt,
    nonce,
    rawBody: "{}",
    contentType: "application/json",
  });
  assert.deepEqual(
    await verifySignedInternalSlackEnvelope({
      secret,
      signedEnvelope: signed,
      nowMilliseconds: issuedAt + 300_001,
    }),
    { ok: false, reason: "timestamp_outside_tolerance" },
  );
  assert.deepEqual(
    await verifySignedInternalSlackEnvelope({
      secret,
      signedEnvelope: signed,
      nowMilliseconds: issuedAt - 30_001,
    }),
    { ok: false, reason: "timestamp_outside_tolerance" },
  );
});

test("reserves a nonce only after signature verification", async () => {
  const signed = await createSignedInternalSlackEnvelope({
    secret,
    issuedAt,
    nonce,
    rawBody: "{}",
    contentType: "application/json",
  });
  const reserved: string[] = [];
  const reserveNonce = (candidate: string) => {
    reserved.push(candidate);
    return false;
  };

  assert.deepEqual(
    await verifySignedInternalSlackEnvelope({
      secret,
      signedEnvelope: signed,
      nowMilliseconds: issuedAt,
      reserveNonce,
    }),
    { ok: false, reason: "nonce_rejected" },
  );
  assert.deepEqual(reserved, [nonce]);

  reserved.length = 0;
  const tampered = { ...signed, signature: `v1=${"0".repeat(64)}` };
  assert.deepEqual(
    await verifySignedInternalSlackEnvelope({
      secret,
      signedEnvelope: tampered,
      nowMilliseconds: issuedAt,
      reserveNonce,
    }),
    { ok: false, reason: "invalid_signature" },
  );
  assert.deepEqual(reserved, []);
});

test("rejects malformed values using safe errors and failure categories", async () => {
  await assert.rejects(
    createSignedInternalSlackEnvelope({
      secret,
      issuedAt,
      nonce,
      rawBody: "sensitive-body",
      contentType: "application/json",
      originalRetryHeaders: { "x-slack-retry-reason": "invalid reason" },
    }),
    (error: unknown) =>
      error instanceof Error &&
      !error.message.includes("sensitive-body") &&
      !error.message.includes(secret) &&
      !error.message.includes("invalid reason"),
  );
  assert.deepEqual(
    await verifySignedInternalSlackEnvelope({ secret, signedEnvelope: null, nowMilliseconds: issuedAt }),
    { ok: false, reason: "malformed_envelope" },
  );
  assert.deepEqual(
    await verifySignedInternalSlackEnvelope({ secret: "", signedEnvelope: {}, nowMilliseconds: issuedAt }),
    { ok: false, reason: "missing_secret" },
  );

  const valid = await createSignedInternalSlackEnvelope({
    secret,
    issuedAt,
    nonce,
    rawBody: "{}",
    contentType: "application/json",
  });
  assert.deepEqual(
    await verifySignedInternalSlackEnvelope({
      secret,
      signedEnvelope: {
        ...valid,
        envelope: { ...valid.envelope, unsignedField: "must-not-be-trusted" },
      },
      nowMilliseconds: issuedAt,
    }),
    { ok: false, reason: "malformed_envelope" },
  );
});

test("generates a fresh nonce when none is supplied", async () => {
  const input = { secret, issuedAt, rawBody: "{}", contentType: "application/json" };
  const first = await createSignedInternalSlackEnvelope(input);
  const second = await createSignedInternalSlackEnvelope(input);
  assert.match(first.envelope.nonce, /^[0-9a-f]{32}$/u);
  assert.notEqual(first.envelope.nonce, second.envelope.nonce);
});
