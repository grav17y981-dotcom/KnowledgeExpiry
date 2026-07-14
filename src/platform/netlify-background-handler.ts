import { createHash } from "node:crypto";
import { parseSlackRequestPayload } from "./slack-request.js";
import {
  MAX_INTERNAL_SLACK_ENVELOPE_BYTES,
  verifySignedInternalSlackEnvelope,
} from "./internal-slack-envelope.js";
import type { SlackEventDeduplicationStore } from "../services/slack-event-deduplication-store.js";
import type {
  BoltBackgroundReceiver,
  SlackDeliveryRetry,
} from "./bolt-background-receiver.js";
import { SlackInteractionResponseError } from "./slack-interaction-responder.js";

const INTERNAL_ENVELOPE_MAX_AGE_MILLISECONDS = 30 * 60 * 1_000;

export type NetlifyBackgroundRuntime = {
  receiver: Pick<BoltBackgroundReceiver, "dispatch">;
  deduplicationStore: SlackEventDeduplicationStore;
  deduplicationMode?: "neon" | "memory";
};

export type NetlifyBackgroundHandlerDependencies = {
  backgroundSecret: string;
  getRuntime: () => Promise<NetlifyBackgroundRuntime>;
  now?: () => number;
  log?: (category: string) => void;
};

export type NetlifyBackgroundOutcome =
  | "processed"
  | "duplicate"
  | "ignored";

function workspaceIdFrom(payload: Record<string, unknown>): string | undefined {
  if (typeof payload.team_id === "string" && payload.team_id.length > 0) {
    return payload.team_id;
  }
  if (payload.team && typeof payload.team === "object" && !Array.isArray(payload.team)) {
    const id = (payload.team as Record<string, unknown>).id;
    if (typeof id === "string" && id.length > 0) return id;
  }
  return undefined;
}

function deliveryIdFrom(payload: Record<string, unknown>, rawBody: string): string | undefined {
  if (payload.type === "event_callback") {
    if (typeof payload.event_id === "string" && payload.event_id.length > 0) {
      return `event:${payload.event_id}`;
    }
    return `event-body:${createHash("sha256").update(rawBody, "utf8").digest("hex")}`;
  }
  if (payload.type === "block_actions") {
    const user = payload.user && typeof payload.user === "object" && !Array.isArray(payload.user)
      ? payload.user as Record<string, unknown>
      : {};
    const container = payload.container && typeof payload.container === "object" && !Array.isArray(payload.container)
      ? payload.container as Record<string, unknown>
      : {};
    const actions = Array.isArray(payload.actions)
      ? payload.actions.map((action) => {
        const value = action && typeof action === "object" && !Array.isArray(action)
          ? action as Record<string, unknown>
          : {};
        return [value.action_id ?? null, value.action_ts ?? null, value.block_id ?? null];
      })
      : [];
    const stableActionIdentity = JSON.stringify([
      user.id ?? null,
      container.channel_id ?? null,
      container.message_ts ?? null,
      container.view_id ?? null,
      actions,
    ]);
    if (actions.length > 0) {
      return `action:${createHash("sha256").update(stableActionIdentity, "utf8").digest("hex")}`;
    }
    return `action-body:${createHash("sha256").update(rawBody, "utf8").digest("hex")}`;
  }
  return undefined;
}

function retryFrom(headers: {
  "x-slack-retry-num"?: string;
  "x-slack-retry-reason"?: string;
}): SlackDeliveryRetry {
  const rawRetryNumber = headers["x-slack-retry-num"];
  const retryNumber = rawRetryNumber === undefined ? undefined : Number(rawRetryNumber);
  return {
    ...(Number.isSafeInteger(retryNumber) && retryNumber! >= 0
      ? { retryNum: retryNumber }
      : {}),
    ...(headers["x-slack-retry-reason"]
      ? { retryReason: headers["x-slack-retry-reason"] }
      : {}),
  };
}

/**
 * Processes a request that Netlify has already accepted into its Background
 * Functions queue. Invalid direct calls are ignored without retrying. Actual
 * processing failures throw a safe, payload-free error so Netlify retries them.
 */
export async function handleNetlifySlackBackground(
  request: Request,
  dependencies: NetlifyBackgroundHandlerDependencies,
): Promise<NetlifyBackgroundOutcome> {
  if (dependencies.backgroundSecret.length < 32) {
    throw new Error("Netlify background transport is not configured");
  }
  if (request.method !== "POST") return "ignored";

  let serializedEnvelope: string;
  try {
    serializedEnvelope = await request.text();
  } catch {
    return "ignored";
  }
  if (
    new TextEncoder().encode(serializedEnvelope).byteLength
    > MAX_INTERNAL_SLACK_ENVELOPE_BYTES
  ) {
    return "ignored";
  }

  let signedEnvelope: unknown;
  try {
    signedEnvelope = JSON.parse(serializedEnvelope) as unknown;
  } catch {
    return "ignored";
  }

  const verified = await verifySignedInternalSlackEnvelope({
    secret: dependencies.backgroundSecret,
    signedEnvelope,
    nowMilliseconds: dependencies.now?.() ?? Date.now(),
    maxAgeMilliseconds: INTERNAL_ENVELOPE_MAX_AGE_MILLISECONDS,
  });
  if (!verified.ok) return "ignored";

  let payload: Record<string, unknown>;
  try {
    payload = parseSlackRequestPayload(
      verified.envelope.rawBody,
      verified.envelope.contentType,
    );
  } catch {
    return "ignored";
  }

  const workspaceId = workspaceIdFrom(payload);
  const deliveryId = deliveryIdFrom(payload, verified.envelope.rawBody);
  if (!workspaceId || !deliveryId) return "ignored";

  const runtime = await dependencies.getRuntime();
  if (runtime.deduplicationMode === "memory") {
    dependencies.log?.("slack_deduplication_not_durable");
  }
  const begin = await runtime.deduplicationStore.begin({ workspaceId, deliveryId });
  if (begin.outcome === "duplicate") return "duplicate";
  if (begin.outcome === "busy") {
    // A prior worker may have crashed. Throwing makes Netlify retry after the
    // bounded lease can be taken over instead of silently losing the delivery.
    throw new Error("Slack delivery is already being processed");
  }

  const lease = begin.outcome === "acquired"
    ? { workspaceId, deliveryId, leaseToken: begin.leaseToken }
    : undefined;
  if (!lease) dependencies.log?.("slack_deduplication_unavailable");

  try {
    await runtime.receiver.dispatch(
      payload,
      retryFrom(verified.envelope.originalRetryHeaders),
    );
  } catch (error) {
    if (error instanceof SlackInteractionResponseError) {
      if (lease) await runtime.deduplicationStore.complete(lease);
      dependencies.log?.("slack_interaction_response_unavailable");
      return "processed";
    }
    if (lease) await runtime.deduplicationStore.fail(lease);
    throw new Error("Slack background processing failed");
  }

  if (lease) {
    const completion = await runtime.deduplicationStore.complete(lease);
    if (completion.outcome !== "completed") {
      // Work already completed externally. Retrying here could duplicate Slack
      // messages, so record only a fixed safe category and return successfully.
      dependencies.log?.("slack_deduplication_completion_unavailable");
    }
  }
  return "processed";
}
