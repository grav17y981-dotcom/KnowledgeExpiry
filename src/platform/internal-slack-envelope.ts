import { hmacSha256Hex, randomHex, verifyHmacSha256Hex } from "./web-crypto.js";

export const INTERNAL_SLACK_ENVELOPE_VERSION = 1 as const;
export const MAX_INTERNAL_SLACK_ENVELOPE_BYTES = 256 * 1024;
export const DEFAULT_INTERNAL_ENVELOPE_MAX_AGE_MILLISECONDS = 5 * 60 * 1000;
export const DEFAULT_INTERNAL_ENVELOPE_FUTURE_SKEW_MILLISECONDS = 30 * 1000;

export type OriginalSlackRetryHeaders = {
  "x-slack-retry-num"?: string;
  "x-slack-retry-reason"?: string;
};

export type InternalSlackEnvelope = {
  version: typeof INTERNAL_SLACK_ENVELOPE_VERSION;
  issuedAt: number;
  nonce: string;
  rawBody: string;
  contentType: string;
  originalRetryHeaders: OriginalSlackRetryHeaders;
};

export type SignedInternalSlackEnvelope = {
  envelope: InternalSlackEnvelope;
  signature: string;
};

export type CreateInternalSlackEnvelopeInput = {
  secret: string;
  rawBody: string;
  contentType: string;
  originalRetryHeaders?: OriginalSlackRetryHeaders;
  issuedAt?: number;
  nonce?: string;
};

const NONCE_PATTERN = /^[0-9A-Za-z_-]{32,128}$/u;
const RETRY_NUMBER_PATTERN = /^\d{1,10}$/u;
const RETRY_REASON_PATTERN = /^[0-9A-Za-z_-]{1,128}$/u;
const ENVELOPE_KEYS = [
  "version",
  "issuedAt",
  "nonce",
  "rawBody",
  "contentType",
  "originalRetryHeaders",
] as const;

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  const keys = Object.keys(value);
  return keys.length === allowed.length && keys.every((key) => allowed.includes(key));
}

function validRetryHeaders(value: unknown): value is OriginalSlackRetryHeaders {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const headers = value as Record<string, unknown>;
  const keys = Object.keys(headers);
  if (keys.some((key) => key !== "x-slack-retry-num" && key !== "x-slack-retry-reason")) {
    return false;
  }
  const retryNumber = headers["x-slack-retry-num"];
  const retryReason = headers["x-slack-retry-reason"];
  return (
    (retryNumber === undefined ||
      (typeof retryNumber === "string" && RETRY_NUMBER_PATTERN.test(retryNumber))) &&
    (retryReason === undefined ||
      (typeof retryReason === "string" && RETRY_REASON_PATTERN.test(retryReason)))
  );
}

function validEnvelope(value: unknown): value is InternalSlackEnvelope {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const envelope = value as Record<string, unknown>;
  return (
    hasOnlyKeys(envelope, ENVELOPE_KEYS) &&
    envelope.version === INTERNAL_SLACK_ENVELOPE_VERSION &&
    Number.isSafeInteger(envelope.issuedAt) &&
    (envelope.issuedAt as number) >= 0 &&
    typeof envelope.nonce === "string" &&
    NONCE_PATTERN.test(envelope.nonce) &&
    typeof envelope.rawBody === "string" &&
    typeof envelope.contentType === "string" &&
    envelope.contentType.trim().length > 0 &&
    envelope.contentType.length <= 512 &&
    !/[\0\r\n]/u.test(envelope.contentType) &&
    validRetryHeaders(envelope.originalRetryHeaders)
  );
}

function canonicalEnvelope(envelope: InternalSlackEnvelope): string {
  return `knowledge-expiry.internal-slack-envelope.v1\n${JSON.stringify([
    envelope.version,
    envelope.issuedAt,
    envelope.nonce,
    envelope.rawBody,
    envelope.contentType,
    envelope.originalRetryHeaders["x-slack-retry-num"] ?? null,
    envelope.originalRetryHeaders["x-slack-retry-reason"] ?? null,
  ])}`;
}

function creationFailure(): Error {
  return new Error("Internal Slack envelope input is invalid");
}

/** Create a tamper-evident envelope for forwarding a verified Slack request. */
export async function createSignedInternalSlackEnvelope({
  secret,
  rawBody,
  contentType,
  originalRetryHeaders = {},
  issuedAt = Date.now(),
  nonce = randomHex(16),
}: CreateInternalSlackEnvelopeInput): Promise<SignedInternalSlackEnvelope> {
  const envelope: InternalSlackEnvelope = {
    version: INTERNAL_SLACK_ENVELOPE_VERSION,
    issuedAt,
    nonce,
    rawBody,
    contentType,
    originalRetryHeaders: { ...originalRetryHeaders },
  };
  if (secret.length === 0 || !validEnvelope(envelope)) {
    throw creationFailure();
  }

  const digest = await hmacSha256Hex(secret, canonicalEnvelope(envelope));
  return { envelope, signature: `v1=${digest}` };
}

export type InternalEnvelopeVerificationFailure =
  | "missing_secret"
  | "malformed_envelope"
  | "timestamp_outside_tolerance"
  | "invalid_signature"
  | "nonce_rejected";

export type InternalEnvelopeVerification =
  | { ok: true; envelope: InternalSlackEnvelope }
  | { ok: false; reason: InternalEnvelopeVerificationFailure };

export type VerifyInternalSlackEnvelopeInput = {
  secret: string;
  signedEnvelope: unknown;
  nowMilliseconds?: number;
  maxAgeMilliseconds?: number;
  maxFutureSkewMilliseconds?: number;
  /** Return true only when this nonce was atomically reserved for first use. */
  reserveNonce?: (nonce: string, issuedAt: number) => boolean | Promise<boolean>;
};

/**
 * Verify integrity and freshness. Pass reserveNonce backed by shared storage when
 * replay protection across serverless instances is required.
 */
export async function verifySignedInternalSlackEnvelope({
  secret,
  signedEnvelope,
  nowMilliseconds = Date.now(),
  maxAgeMilliseconds = DEFAULT_INTERNAL_ENVELOPE_MAX_AGE_MILLISECONDS,
  maxFutureSkewMilliseconds = DEFAULT_INTERNAL_ENVELOPE_FUTURE_SKEW_MILLISECONDS,
  reserveNonce,
}: VerifyInternalSlackEnvelopeInput): Promise<InternalEnvelopeVerification> {
  if (secret.length === 0) {
    return { ok: false, reason: "missing_secret" };
  }
  if (
    signedEnvelope === null ||
    typeof signedEnvelope !== "object" ||
    Array.isArray(signedEnvelope) ||
    !Number.isFinite(nowMilliseconds) ||
    !Number.isFinite(maxAgeMilliseconds) ||
    maxAgeMilliseconds < 0 ||
    !Number.isFinite(maxFutureSkewMilliseconds) ||
    maxFutureSkewMilliseconds < 0
  ) {
    return { ok: false, reason: "malformed_envelope" };
  }

  const candidate = signedEnvelope as Record<string, unknown>;
  if (
    !hasOnlyKeys(candidate, ["envelope", "signature"]) ||
    !validEnvelope(candidate.envelope) ||
    typeof candidate.signature !== "string"
  ) {
    return { ok: false, reason: "malformed_envelope" };
  }
  const envelope = candidate.envelope;

  if (
    envelope.issuedAt < nowMilliseconds - maxAgeMilliseconds ||
    envelope.issuedAt > nowMilliseconds + maxFutureSkewMilliseconds
  ) {
    return { ok: false, reason: "timestamp_outside_tolerance" };
  }

  const signatureMatch = /^v1=([0-9a-f]{64})$/u.exec(candidate.signature);
  if (!signatureMatch) {
    return { ok: false, reason: "invalid_signature" };
  }
  const validSignature = await verifyHmacSha256Hex(
    secret,
    canonicalEnvelope(envelope),
    signatureMatch[1],
  );
  if (!validSignature) {
    return { ok: false, reason: "invalid_signature" };
  }

  if (reserveNonce && !(await reserveNonce(envelope.nonce, envelope.issuedAt))) {
    return { ok: false, reason: "nonce_rejected" };
  }

  return { ok: true, envelope };
}
