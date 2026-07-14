import { verifyHmacSha256Hex } from "./web-crypto.js";

export const DEFAULT_SLACK_SIGNATURE_TOLERANCE_SECONDS = 5 * 60;

export type SlackSignatureFailure =
  | "missing_signing_secret"
  | "missing_headers"
  | "invalid_timestamp"
  | "timestamp_outside_tolerance"
  | "unsupported_signature_version"
  | "invalid_signature";

export type SlackSignatureVerification =
  | { ok: true }
  | { ok: false; reason: SlackSignatureFailure };

export type VerifySlackSignatureInput = {
  signingSecret: string;
  rawBody: string;
  signature: string | null | undefined;
  timestamp: string | number | null | undefined;
  nowMilliseconds?: number;
  toleranceSeconds?: number;
};

/**
 * Verify the signature over the exact, undecoded request body. This is async so
 * the same implementation works with Web Crypto in Node and edge runtimes.
 */
export async function verifySlackRequestSignature({
  signingSecret,
  rawBody,
  signature,
  timestamp,
  nowMilliseconds = Date.now(),
  toleranceSeconds = DEFAULT_SLACK_SIGNATURE_TOLERANCE_SECONDS,
}: VerifySlackSignatureInput): Promise<SlackSignatureVerification> {
  if (signingSecret.length === 0) {
    return { ok: false, reason: "missing_signing_secret" };
  }
  if (!signature || timestamp === null || timestamp === undefined || timestamp === "") {
    return { ok: false, reason: "missing_headers" };
  }

  const timestampText = String(timestamp);
  if (!/^\d{1,16}$/u.test(timestampText)) {
    return { ok: false, reason: "invalid_timestamp" };
  }

  const timestampSeconds = Number(timestampText);
  if (
    !Number.isSafeInteger(timestampSeconds) ||
    !Number.isFinite(nowMilliseconds) ||
    !Number.isFinite(toleranceSeconds) ||
    toleranceSeconds < 0
  ) {
    return { ok: false, reason: "invalid_timestamp" };
  }

  const deltaMilliseconds = Math.abs(nowMilliseconds - timestampSeconds * 1000);
  if (deltaMilliseconds > toleranceSeconds * 1000) {
    return { ok: false, reason: "timestamp_outside_tolerance" };
  }

  const match = /^v0=([0-9a-f]{64})$/u.exec(signature);
  if (!match) {
    return {
      ok: false,
      reason: signature.startsWith("v0=") ? "invalid_signature" : "unsupported_signature_version",
    };
  }

  const valid = await verifyHmacSha256Hex(
    signingSecret,
    `v0:${timestampText}:${rawBody}`,
    match[1],
  );
  return valid ? { ok: true } : { ok: false, reason: "invalid_signature" };
}

export type SlackRequestPayload = Record<string, unknown>;

export type SlackRequestParseFailure =
  | "unsupported_content_type"
  | "invalid_json"
  | "payload_must_be_an_object"
  | "duplicate_form_field";

export class SlackRequestParseError extends Error {
  readonly code: SlackRequestParseFailure;

  constructor(code: SlackRequestParseFailure) {
    super(`Slack request body could not be parsed (${code})`);
    this.name = "SlackRequestParseError";
    this.code = code;
  }
}

function asPayload(value: unknown): SlackRequestPayload {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new SlackRequestParseError("payload_must_be_an_object");
  }
  return value as SlackRequestPayload;
}

function parseJsonPayload(rawBody: string): SlackRequestPayload {
  try {
    return asPayload(JSON.parse(rawBody) as unknown);
  } catch (error) {
    if (error instanceof SlackRequestParseError) {
      throw error;
    }
    throw new SlackRequestParseError("invalid_json");
  }
}

/** Parse Slack's JSON event bodies and form-encoded interaction/command bodies. */
export function parseSlackRequestPayload(rawBody: string, contentType: string): SlackRequestPayload {
  const mediaType = contentType.split(";", 1)[0]?.trim().toLowerCase();
  if (mediaType === "application/json") {
    return parseJsonPayload(rawBody);
  }
  if (mediaType !== "application/x-www-form-urlencoded") {
    throw new SlackRequestParseError("unsupported_content_type");
  }

  const params = new URLSearchParams(rawBody);
  const payloadValues = params.getAll("payload");
  if (payloadValues.length > 1) {
    throw new SlackRequestParseError("duplicate_form_field");
  }
  if (payloadValues.length === 1) {
    return parseJsonPayload(payloadValues[0]);
  }

  const result: SlackRequestPayload = {};
  for (const [key, value] of params) {
    if (Object.prototype.hasOwnProperty.call(result, key)) {
      throw new SlackRequestParseError("duplicate_form_field");
    }
    Object.defineProperty(result, key, {
      value,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  return result;
}

export type SlackUrlVerificationPayload = SlackRequestPayload & {
  type: "url_verification";
  challenge: string;
};

export function isSlackUrlVerificationPayload(
  payload: SlackRequestPayload,
): payload is SlackUrlVerificationPayload {
  return payload.type === "url_verification" && typeof payload.challenge === "string";
}

export function getSlackUrlVerificationChallenge(payload: SlackRequestPayload): string | undefined {
  return isSlackUrlVerificationPayload(payload) ? payload.challenge : undefined;
}
