import {
  MAX_INTERNAL_SLACK_ENVELOPE_BYTES,
  verifySignedInternalSlackEnvelope,
} from "./internal-slack-envelope.js";
const INTERNAL_ENVELOPE_MAX_AGE_MILLISECONDS = 30 * 60 * 1_000;

export type BackgroundGateContext = {
  next(request: Request): Promise<Response>;
};

export type BackgroundGateDependencies = {
  backgroundSecret: string;
  now?: () => number;
};

function reject(status: number): Response {
  return new Response("", {
    status,
    headers: { "cache-control": "no-store" },
  });
}

/** Prevent unauthenticated callers from consuming Background Function credits. */
export async function handleSlackBackgroundGate(
  request: Request,
  context: BackgroundGateContext,
  dependencies: BackgroundGateDependencies,
): Promise<Response> {
  if (request.method !== "POST") return reject(405);
  if (dependencies.backgroundSecret.length < 32) return reject(503);

  let serializedEnvelope: string;
  try {
    serializedEnvelope = await request.text();
  } catch {
    return reject(400);
  }
  if (
    new TextEncoder().encode(serializedEnvelope).byteLength
    > MAX_INTERNAL_SLACK_ENVELOPE_BYTES
  ) {
    return reject(413);
  }

  let candidate: unknown;
  try {
    candidate = JSON.parse(serializedEnvelope) as unknown;
  } catch {
    return reject(400);
  }
  const verified = await verifySignedInternalSlackEnvelope({
    secret: dependencies.backgroundSecret,
    signedEnvelope: candidate,
    nowMilliseconds: dependencies.now?.() ?? Date.now(),
    maxAgeMilliseconds: INTERNAL_ENVELOPE_MAX_AGE_MILLISECONDS,
  });
  if (!verified.ok) return reject(401);

  const forwarded = new Request(request, { body: serializedEnvelope });
  return context.next(forwarded);
}
