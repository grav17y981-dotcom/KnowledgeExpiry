import assert from "node:assert/strict";
import test from "node:test";
import { createSignedInternalSlackEnvelope } from "../src/platform/internal-slack-envelope.js";
import {
  handleNetlifySlackBackground,
  type NetlifyBackgroundRuntime,
} from "../src/platform/netlify-background-handler.js";
import { InMemorySlackEventDeduplicationStore } from "../src/services/slack-event-deduplication-store.js";
import { SlackInteractionResponseError } from "../src/platform/slack-interaction-responder.js";

const backgroundSecret = "test-background-secret-at-least-32-characters";
const now = 1_800_000_000_000;

async function backgroundRequest(
  payload: Record<string, unknown>,
  contentType = "application/json",
): Promise<Request> {
  const rawBody = contentType === "application/json"
    ? JSON.stringify(payload)
    : new URLSearchParams({ payload: JSON.stringify(payload) }).toString();
  const signed = await createSignedInternalSlackEnvelope({
    secret: backgroundSecret,
    rawBody,
    contentType,
    issuedAt: now,
    nonce: "0123456789abcdef0123456789abcdef",
    originalRetryHeaders: {
      "x-slack-retry-num": "1",
      "x-slack-retry-reason": "http_timeout",
    },
  });
  return new Request("https://knowledge-expiry.netlify.app/internal/slack-background", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(signed),
  });
}

function runtimeWith(
  dispatch: NetlifyBackgroundRuntime["receiver"]["dispatch"],
  store = new InMemorySlackEventDeduplicationStore({
    createLeaseToken: () => "lease-token",
  }),
): NetlifyBackgroundRuntime {
  return { receiver: { dispatch }, deduplicationStore: store };
}

test("background handler processes a signed event once across duplicate invocations", async () => {
  const calls: Array<{ body: Record<string, unknown>; retryNum?: number; retryReason?: string }> = [];
  const runtime = runtimeWith(async (body, retry) => {
    calls.push({ body, ...retry });
    return { acknowledged: true };
  });
  const dependencies = {
    backgroundSecret,
    now: () => now,
    getRuntime: async () => runtime,
  };
  const payload = {
    type: "event_callback",
    team_id: "T123",
    event_id: "Ev123",
    event: { type: "message", text: "What is current?" },
  };

  assert.equal(
    await handleNetlifySlackBackground(await backgroundRequest(payload), dependencies),
    "processed",
  );
  assert.equal(
    await handleNetlifySlackBackground(await backgroundRequest(payload), dependencies),
    "duplicate",
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.body.event_id, "Ev123");
  assert.equal(calls[0]?.retryNum, 1);
  assert.equal(calls[0]?.retryReason, "http_timeout");
});

test("background handler releases a failed delivery so Netlify can retry it", async () => {
  let attempts = 0;
  const runtime = runtimeWith(async () => {
    attempts += 1;
    if (attempts === 1) throw new Error("simulated downstream failure");
    return { acknowledged: true };
  });
  const dependencies = {
    backgroundSecret,
    now: () => now,
    getRuntime: async () => runtime,
  };
  const payload = {
    type: "event_callback",
    team_id: "T123",
    event_id: "EvRetry",
    event: { type: "message" },
  };

  await assert.rejects(
    handleNetlifySlackBackground(await backgroundRequest(payload), dependencies),
    /Slack background processing failed/u,
  );
  assert.equal(
    await handleNetlifySlackBackground(await backgroundRequest(payload), dependencies),
    "processed",
  );
  assert.equal(attempts, 2);
});

test("background handler deduplicates form-encoded actions", async () => {
  let calls = 0;
  const runtime = runtimeWith(async (body) => {
    calls += 1;
    assert.equal(body.type, "block_actions");
    return { acknowledged: true };
  });
  const payload = {
    type: "block_actions",
    team: { id: "T123" },
    user: { id: "U123" },
    actions: [{ action_id: "verify", action_ts: "1.2" }],
  };
  const dependencies = {
    backgroundSecret,
    now: () => now,
    getRuntime: async () => runtime,
  };

  assert.equal(
    await handleNetlifySlackBackground(
      await backgroundRequest(payload, "application/x-www-form-urlencoded"),
      dependencies,
    ),
    "processed",
  );
  assert.equal(
    await handleNetlifySlackBackground(
      await backgroundRequest(payload, "application/x-www-form-urlencoded"),
      dependencies,
    ),
    "duplicate",
  );
  assert.equal(calls, 1);
});

test("background handler ignores unauthenticated direct calls before runtime initialization", async () => {
  let runtimeCalls = 0;
  const result = await handleNetlifySlackBackground(
    new Request("https://knowledge-expiry.netlify.app/internal/slack-background", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ envelope: {}, signature: "v1=invalid" }),
    }),
    {
      backgroundSecret,
      now: () => now,
      getRuntime: async () => {
        runtimeCalls += 1;
        return runtimeWith(async () => ({ acknowledged: true }));
      },
    },
  );

  assert.equal(result, "ignored");
  assert.equal(runtimeCalls, 0);
});

test("background handler asks Netlify to retry while another lease is active", async () => {
  const runtime: NetlifyBackgroundRuntime = {
    receiver: { dispatch: async () => ({ acknowledged: true }) },
    deduplicationStore: {
      begin: async () => ({ outcome: "busy" }),
      complete: async () => ({ outcome: "lease_lost" }),
      fail: async () => ({ outcome: "lease_lost" }),
    },
  };
  const payload = {
    type: "event_callback",
    team_id: "T123",
    event_id: "EvBusy",
    event: { type: "message" },
  };

  await assert.rejects(
    handleNetlifySlackBackground(await backgroundRequest(payload), {
      backgroundSecret,
      now: () => now,
      getRuntime: async () => runtime,
    }),
    /already being processed/u,
  );
});

test("background handler fails open with a safe warning when durable deduplication is unavailable", async () => {
  const warnings: string[] = [];
  let calls = 0;
  const runtime: NetlifyBackgroundRuntime = {
    receiver: {
      dispatch: async () => {
        calls += 1;
        return { acknowledged: true };
      },
    },
    deduplicationStore: {
      begin: async () => ({ outcome: "unavailable", reason: "temporarily_unavailable" }),
      complete: async () => ({ outcome: "unavailable", reason: "temporarily_unavailable" }),
      fail: async () => ({ outcome: "unavailable", reason: "temporarily_unavailable" }),
    },
  };
  const payload = {
    type: "event_callback",
    team_id: "T123",
    event_id: "EvNoStore",
    event: { type: "message" },
  };

  assert.equal(
    await handleNetlifySlackBackground(await backgroundRequest(payload), {
      backgroundSecret,
      now: () => now,
      getRuntime: async () => runtime,
      log: (category) => warnings.push(category),
    }),
    "processed",
  );
  assert.equal(calls, 1);
  assert.deepEqual(warnings, ["slack_deduplication_unavailable"]);
});

test("background handler reports process-local deduplication as degraded", async () => {
  const warnings: string[] = [];
  const runtime = runtimeWith(async () => ({ acknowledged: true }));
  runtime.deduplicationMode = "memory";
  const payload = {
    type: "event_callback",
    team_id: "T123",
    event_id: "EvMemoryStore",
    event: { type: "message" },
  };

  assert.equal(
    await handleNetlifySlackBackground(await backgroundRequest(payload), {
      backgroundSecret,
      now: () => now,
      getRuntime: async () => runtime,
      log: (category) => warnings.push(category),
    }),
    "processed",
  );
  assert.deepEqual(warnings, ["slack_deduplication_not_durable"]);
});

test("background handler completes instead of duplicating effects when only response_url feedback fails", async () => {
  const warnings: string[] = [];
  let calls = 0;
  const runtime = runtimeWith(async () => {
    calls += 1;
    throw new SlackInteractionResponseError("Slack interaction response failed");
  });
  const dependencies = {
    backgroundSecret,
    now: () => now,
    getRuntime: async () => runtime,
    log: (category: string) => warnings.push(category),
  };
  const payload = {
    type: "block_actions",
    team: { id: "T123" },
    user: { id: "U123" },
    actions: [{ action_id: "verify", action_ts: "1.2" }],
  };

  assert.equal(
    await handleNetlifySlackBackground(
      await backgroundRequest(payload, "application/x-www-form-urlencoded"),
      dependencies,
    ),
    "processed",
  );
  assert.equal(
    await handleNetlifySlackBackground(
      await backgroundRequest(payload, "application/x-www-form-urlencoded"),
      dependencies,
    ),
    "duplicate",
  );
  assert.equal(calls, 1);
  assert.deepEqual(warnings, ["slack_interaction_response_unavailable"]);
});
