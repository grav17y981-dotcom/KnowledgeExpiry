import {
  createSignedInternalSlackEnvelope,
  MAX_INTERNAL_SLACK_ENVELOPE_BYTES,
  type OriginalSlackRetryHeaders,
} from "./internal-slack-envelope.js";
import {
  getSlackUrlVerificationChallenge,
  parseSlackRequestPayload,
  verifySlackRequestSignature,
} from "./slack-request.js";

const MAX_SLACK_BODY_BYTES = 128 * 1024;
const BACKGROUND_FUNCTION_PATH = "/internal/slack-background";
const DEFAULT_QUEUE_HANDOFF_TIMEOUT_MILLISECONDS = 2_200;

export type SlackIngressDependencies = {
  signingSecret: string;
  backgroundSecret: string;
  fetch?: typeof fetch;
  now?: () => number;
  backgroundPath?: string;
  handoffTimeoutMilliseconds?: number;
};

function response(status: number, body = ""): Response {
  return new Response(body, {
    status,
    headers: {
      "content-type": body ? "application/json; charset=utf-8" : "text/plain; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function retryHeaders(request: Request): OriginalSlackRetryHeaders {
  const retryNumber = request.headers.get("x-slack-retry-num");
  const retryReason = request.headers.get("x-slack-retry-reason");
  return {
    ...(retryNumber ? { "x-slack-retry-num": retryNumber } : {}),
    ...(retryReason ? { "x-slack-retry-reason": retryReason } : {}),
  };
}

function supportedBackgroundPayload(payload: Record<string, unknown>): boolean {
  return payload.type === "event_callback" || payload.type === "block_actions";
}

function isExactSlackSslCheck(payload: Record<string, unknown>): boolean {
  const keys = Object.keys(payload);
  return payload.ssl_check === "1"
    && keys.every((key) => key === "ssl_check" || key === "token");
}

/** Fast, edge-safe Slack ingress. No Slack search, database, or Bolt work runs here. */
export async function handleSlackIngress(
  request: Request,
  dependencies: SlackIngressDependencies,
): Promise<Response> {
  if (request.method !== "POST") {
    return response(405, '{"error":"method_not_allowed"}');
  }
  if (!dependencies.signingSecret || dependencies.backgroundSecret.length < 32) {
    return response(503, '{"error":"service_not_configured"}');
  }

  let rawBody: string;
  try {
    rawBody = await request.text();
  } catch {
    return response(400, '{"error":"invalid_request_body"}');
  }
  if (new TextEncoder().encode(rawBody).byteLength > MAX_SLACK_BODY_BYTES) {
    return response(413, '{"error":"request_too_large"}');
  }

  const now = dependencies.now?.() ?? Date.now();
  const signatureResult = await verifySlackRequestSignature({
    signingSecret: dependencies.signingSecret,
    rawBody,
    signature: request.headers.get("x-slack-signature"),
    timestamp: request.headers.get("x-slack-request-timestamp"),
    nowMilliseconds: now,
  });
  if (!signatureResult.ok) {
    return response(401, '{"error":"invalid_slack_signature"}');
  }

  const contentType = request.headers.get("content-type") ?? "";
  let payload: Record<string, unknown>;
  try {
    payload = parseSlackRequestPayload(rawBody, contentType);
  } catch {
    return response(400, '{"error":"invalid_slack_payload"}');
  }

  const challenge = getSlackUrlVerificationChallenge(payload);
  if (challenge !== undefined) {
    return response(200, JSON.stringify({ challenge }));
  }
  if (isExactSlackSslCheck(payload)) {
    return response(200);
  }
  if (!supportedBackgroundPayload(payload)) {
    return response(400, '{"error":"unsupported_slack_payload"}');
  }

  let signedEnvelope;
  try {
    signedEnvelope = await createSignedInternalSlackEnvelope({
      secret: dependencies.backgroundSecret,
      rawBody,
      contentType,
      originalRetryHeaders: retryHeaders(request),
      issuedAt: now,
    });
  } catch {
    return response(503, '{"error":"handoff_unavailable"}');
  }

  const serializedEnvelope = JSON.stringify(signedEnvelope);
  if (
    new TextEncoder().encode(serializedEnvelope).byteLength
    > MAX_INTERNAL_SLACK_ENVELOPE_BYTES
  ) {
    return response(413, '{"error":"request_too_large"}');
  }

  const backgroundUrl = new URL(
    dependencies.backgroundPath ?? BACKGROUND_FUNCTION_PATH,
    request.url,
  );
  const handoffTimeout = dependencies.handoffTimeoutMilliseconds
    ?? DEFAULT_QUEUE_HANDOFF_TIMEOUT_MILLISECONDS;
  if (!Number.isFinite(handoffTimeout) || handoffTimeout <= 0) {
    return response(503, '{"error":"handoff_unavailable"}');
  }
  const abortController = new AbortController();
  const timeoutId = setTimeout(() => abortController.abort(), handoffTimeout);
  try {
    const queued = await (dependencies.fetch ?? fetch)(backgroundUrl, {
      method: "POST",
      headers: { "content-type": "application/json; charset=utf-8" },
      body: serializedEnvelope,
      redirect: "error",
      signal: abortController.signal,
    });
    if (queued.status !== 202) {
      return response(503, '{"error":"handoff_unavailable"}');
    }
  } catch {
    return response(503, '{"error":"handoff_unavailable"}');
  } finally {
    clearTimeout(timeoutId);
  }

  // Slack interactions require an HTTP 200 acknowledgement within three seconds.
  return response(200);
}
