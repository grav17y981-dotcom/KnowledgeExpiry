import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { createKnowledgeExpiryApp } from "../src/app.js";
import {
  FRESHNESS_ACTION_IDS,
  OWNER_SELECT_ACTION_ID,
  encodeFreshnessActionValue,
  ownerSelectBlockId,
  parseFreshnessActionValue,
  questionKeyFor,
} from "../src/schemas/verification-action.js";
import { InMemoryVerificationStore } from "../src/services/verification-store.js";

const signingSecret = "test-signing-secret";

function signedSlackHeaders(body: string, timestamp: string) {
  const signature = `v0=${createHmac("sha256", signingSecret)
    .update(`v0:${timestamp}:${body}`)
    .digest("hex")}`;
  return {
    "content-type": "application/x-www-form-urlencoded",
    "x-slack-request-timestamp": timestamp,
    "x-slack-signature": signature,
  };
}

test("Slack client does not automatically retry ambiguous message writes", () => {
  const app = createKnowledgeExpiryApp({
    SLACK_BOT_TOKEN: "xoxb-test",
    SLACK_SIGNING_SECRET: signingSecret,
    NODE_ENV: "test",
    PORT: 3000,
    LOG_LEVEL: "error",
  }, {
    authorize: async () => ({
      botToken: "xoxb-test",
      botId: "B1234567890",
      botUserId: "U1234567890",
      teamId: "T1234567890",
    }),
  });

  assert.equal(app.webClientOptions.retryConfig?.retries, 0);
  assert.equal(app.webClientOptions.rejectRateLimitedCalls, true);
});

async function waitFor<T>(promise: Promise<T>, label: string): Promise<T> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error(`${label} timeout`)), 2_000);
      }),
    ]);
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

test("HTTP mode exposes a non-cached health route", async () => {
  const app = createKnowledgeExpiryApp({
    SLACK_BOT_TOKEN: "xoxb-test",
    SLACK_SIGNING_SECRET: signingSecret,
    NODE_ENV: "test",
    PORT: 3000,
    LOG_LEVEL: "error",
  }, {
    verificationStore: new InMemoryVerificationStore(),
    authorize: async () => ({
      botToken: "xoxb-test",
      botId: "B1234567890",
      botUserId: "U1234567890",
      teamId: "T1234567890",
    }),
  });

  const server = await app.start(0);
  try {
    const address = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const health = await fetch(`${baseUrl}/health`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { status: "ok" });
    assert.equal(health.headers.get("cache-control"), "no-store");

  } finally {
    await app.stop();
  }
});

test("HTTP mode rejects a Slack request with an invalid signature", async () => {
  const app = createKnowledgeExpiryApp({
    SLACK_BOT_TOKEN: "xoxb-test",
    SLACK_SIGNING_SECRET: signingSecret,
    NODE_ENV: "test",
    PORT: 3000,
    LOG_LEVEL: "error",
  }, {
    verificationStore: new InMemoryVerificationStore(),
    authorize: async () => ({
      botToken: "xoxb-test",
      botId: "B1234567890",
      botUserId: "U1234567890",
      teamId: "T1234567890",
    }),
  });

  const server = await app.start(0);
  try {
    const address = server.address() as AddressInfo;
    const encodedBody = `payload=${encodeURIComponent(JSON.stringify({
      type: "block_actions",
      team: { id: "T1234567890" },
      user: { id: "U1234567890" },
      actions: [],
    }))}`;
    const timestamp = String(Math.floor(Date.now() / 1_000));
    const response = await fetch(`http://127.0.0.1:${address.port}/slack/events`, {
      method: "POST",
      headers: {
        ...signedSlackHeaders(encodedBody, timestamp),
        "x-slack-signature": "v0=invalid",
      },
      body: encodedBody,
    });

    assert.equal(response.status, 401);
  } finally {
    await app.stop();
  }
});

test("app-authored and tokenless DM events cannot trigger a self-reply loop", async () => {
  const slackApiRequests: string[] = [];
  const slackApiServer = createServer(async (request, response) => {
    for await (const _chunk of request) {
      // Drain the request before responding, just like Slack's Web API.
    }
    slackApiRequests.push(request.url ?? "unknown");
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ ok: true, channel: "D1234567890", ts: "1710000001.000001" }));
  });
  await new Promise<void>((resolve) => slackApiServer.listen(0, "127.0.0.1", resolve));
  const slackApiPort = (slackApiServer.address() as AddressInfo).port;

  const app = createKnowledgeExpiryApp({
    SLACK_BOT_TOKEN: "xoxb-test",
    SLACK_SIGNING_SECRET: signingSecret,
    NODE_ENV: "test",
    PORT: 3000,
    LOG_LEVEL: "error",
  }, {
    verificationStore: new InMemoryVerificationStore(),
    slackApiUrl: `http://127.0.0.1:${slackApiPort}/api/`,
    authorize: async () => ({
      botToken: "xoxb-test",
      teamId: "T1234567890",
    }),
  });
  const appServer = await app.start(0);

  try {
    const appPort = (appServer.address() as AddressInfo).port;
    const timestamp = String(Math.floor(Date.now() / 1_000));
    const events = [
      {
        event_id: "EvAppAuthoredByUserId",
        event: {
          type: "message",
          channel_type: "im",
          channel: "D1234567890",
          user: "U9999999999",
          text: "I need a Slack interaction token to search public workspace context.",
          ts: "1710000000.000005",
        },
      },
      {
        event_id: "EvAppAuthoredByMetadata",
        event: {
          type: "message",
          channel_type: "im",
          channel: "D1234567890",
          user: "U8888888888",
          app_id: "A1234567890",
          bot_id: "B1234567890",
          bot_profile: { id: "B1234567890" },
          text: "I need a Slack interaction token to search public workspace context.",
          ts: "1710000000.000006",
        },
      },
      {
        event_id: "EvMissingActionToken",
        event: {
          type: "message",
          channel_type: "im",
          channel: "D1234567890",
          user: "U1234567890",
          text: "What is our current production deployment process?",
          ts: "1710000000.000007",
        },
      },
    ];

    for (const event of events) {
      const payload = JSON.stringify({
        type: "event_callback",
        team_id: "T1234567890",
        api_app_id: "A1234567890",
        event_time: Math.floor(Date.now() / 1_000),
        ...event,
      });
      const response = await fetch(`http://127.0.0.1:${appPort}/slack/events`, {
        method: "POST",
        headers: {
          ...signedSlackHeaders(payload, timestamp),
          "content-type": "application/json",
        },
        body: payload,
      });
      assert.equal(response.status, 200);
    }

    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(slackApiRequests, []);
  } finally {
    await app.stop();
    await new Promise<void>((resolve, reject) => slackApiServer.close((error) => error ? reject(error) : resolve()));
  }
});

test("a signed message event searches mocked Slack context and posts source-backed Block Kit", async () => {
  const store = new InMemoryVerificationStore({
    now: () => new Date("2026-07-13T22:00:00.000Z"),
  });
  const searchRequests: URLSearchParams[] = [];
  const statusRequests: URLSearchParams[] = [];
  let postedMessage: URLSearchParams | undefined;
  let resolvePostedMessage!: () => void;
  const messagePosted = new Promise<void>((resolve) => { resolvePostedMessage = resolve; });
  const slackApiServer = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += String(chunk);
    const fields = new URLSearchParams(body);
    response.setHeader("content-type", "application/json");

    if (request.url === "/api/assistant.threads.setStatus") {
      statusRequests.push(fields);
      response.end(JSON.stringify({ ok: true }));
      return;
    }

    if (request.url === "/api/assistant.search.context") {
      searchRequests.push(fields);
      response.end(JSON.stringify({
        ok: true,
        results: {
          messages: [
            {
              channel_id: "CENGINEERING",
              message_ts: "1710000000.000003",
              author_user_id: "UVERCEL",
              permalink: "https://example.slack.com/archives/CENGINEERING/p1710000000000003",
              content: "Starting today, production is deployed through Vercel. The Heroku pipeline has been retired. Please do not use the older Heroku instructions.",
            },
            {
              channel_id: "CENGINEERING",
              message_ts: "1710000000.000002",
              author_user_id: "UHEROKU",
              permalink: "https://example.slack.com/archives/CENGINEERING/p1710000000000002",
              content: "Production deployments are handled through Heroku. Run npm run deploy:prod after merging into main.",
            },
            {
              channel_id: "CENGINEERING",
              message_ts: "1710000000.000001",
              author_user_id: "UJOINED",
              subtype: "channel_join",
              content: "<@UJOINED> has joined the channel",
            },
          ],
        },
      }));
      return;
    }

    if (request.url === "/api/chat.postMessage") {
      postedMessage = fields;
      response.end(JSON.stringify({ ok: true, channel: fields.get("channel"), ts: "1710000001.000001" }));
      resolvePostedMessage();
      return;
    }

    response.statusCode = 404;
    response.end(JSON.stringify({ ok: false, error: "unknown_method" }));
  });
  await new Promise<void>((resolve) => slackApiServer.listen(0, "127.0.0.1", resolve));
  const slackApiPort = (slackApiServer.address() as AddressInfo).port;

  const app = createKnowledgeExpiryApp({
    SLACK_BOT_TOKEN: "xoxb-test",
    SLACK_SIGNING_SECRET: signingSecret,
    NODE_ENV: "test",
    PORT: 3000,
    LOG_LEVEL: "error",
  }, {
    verificationStore: store,
    slackApiUrl: `http://127.0.0.1:${slackApiPort}/api/`,
    authorize: async () => ({
      botToken: "xoxb-test",
      botId: "B1234567890",
      botUserId: "U9999999999",
      teamId: "T1234567890",
    }),
  });
  const appServer = await app.start(0);

  try {
    const question = "What is our current production deployment process?";
    const payload = JSON.stringify({
      type: "event_callback",
      team_id: "T1234567890",
      api_app_id: "A1234567890",
      event_id: "Ev1234567890",
      event_time: Math.floor(Date.now() / 1_000),
      event: {
        type: "message",
        channel_type: "im",
        channel: "D1234567890",
        user: "U1234567890",
        text: question,
        ts: "1710000000.000004",
        action_token: "test-action-token",
      },
    });
    const timestamp = String(Math.floor(Date.now() / 1_000));
    const appPort = (appServer.address() as AddressInfo).port;
    const response = await fetch(`http://127.0.0.1:${appPort}/slack/events`, {
      method: "POST",
      headers: {
        ...signedSlackHeaders(payload, timestamp),
        "content-type": "application/json",
      },
      body: payload,
    });
    assert.equal(response.status, 200);
    await waitFor(messagePosted, "chat.postMessage");

    assert.equal(statusRequests.length, 1);
    assert.equal(statusRequests[0]?.get("channel_id"), "D1234567890");
    assert.equal(statusRequests[0]?.get("thread_ts"), "1710000000.000004");
    assert.match(statusRequests[0]?.get("status") ?? "", /checking knowledge freshness/u);
    assert.equal(searchRequests.length, 2);
    assert.deepEqual(
      searchRequests.map((requestFields) => requestFields.get("query")).sort(),
      ["production", "production deployed"],
    );
    for (const requestFields of searchRequests) {
      assert.equal(requestFields.get("action_token"), "test-action-token");
      assert.equal(requestFields.get("disable_semantic_search"), "true");
      assert.equal(requestFields.get("include_bots"), "false");
    }

    assert.ok(postedMessage);
    assert.equal(postedMessage.get("channel"), "D1234567890");
    assert.equal(postedMessage.get("thread_ts"), "1710000000.000004");
    assert.match(postedMessage.get("text") ?? "", /^superseded:/);
    const blocks = JSON.parse(postedMessage.get("blocks") ?? "[]") as Array<Record<string, unknown>>;
    const sourcesBlock = blocks.find((block) => {
      const text = block.text as { text?: string } | undefined;
      return block.type === "section" && text?.text?.startsWith("*Sources*");
    });
    const sourcesText = (sourcesBlock?.text as { text?: string } | undefined)?.text ?? "";
    assert.match(sourcesText, /original: Production deployments are handled through Heroku/);
    assert.match(sourcesText, /replacement: Starting today, production is deployed through Vercel/);
    assert.doesNotMatch(sourcesText, /joined the channel/);

    const actionBlock = blocks.find((block) => block.type === "actions") as {
      elements?: Array<{ action_id?: string; value?: string }>;
    } | undefined;
    const signedButtons = actionBlock?.elements?.filter(({ value }) => typeof value === "string") ?? [];
    assert.ok(signedButtons.length > 0);
    for (const button of signedButtons) {
      const parsed = parseFreshnessActionValue(button.action_id, button.value, {
        signingSecret,
        workspaceId: "T1234567890",
        now: Date.now(),
      });
      assert.equal(parsed.questionKey, questionKeyFor(question));
      assert.equal(parsed.requesterUserId, "U1234567890");
      assert.equal(parsed.ownerUserId, "UVERCEL");
      assert.doesNotMatch(
        button.value ?? "",
        /Production deployments|Heroku pipeline|Starting today|CENGINEERING|1710000000/iu,
      );
    }
  } finally {
    await app.stop();
    await new Promise<void>((resolve, reject) => slackApiServer.close((error) => error ? reject(error) : resolve()));
  }
});

test("a signed owner selection forwards the visible result without a persisted review context", async () => {
  const store = new InMemoryVerificationStore({
    now: () => new Date("2026-07-13T22:00:00.000Z"),
  });
  const question = "Who owns vendor onboarding?";
  const questionKey = questionKeyFor(question);
  const issuedAt = Math.floor(Date.now() / 1_000);
  const originalBlocks = [
    {
      type: "header",
      text: { type: "plain_text", text: "Knowledge freshness check" },
    },
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*:large_yellow_circle: Needs review*\n*Question:* ${question}\n*Why:* An owner should confirm the current process.`,
      },
    },
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: "*Sources*\noriginal: Use the approved vendor-onboarding checklist.",
      },
    },
    {
      type: "actions",
      block_id: "original-actions",
      elements: [{
        type: "button",
        action_id: "unsafe-original-action",
        text: { type: "plain_text", text: "Do not forward" },
        value: "untrusted",
      }],
    },
  ];

  let postedReview: URLSearchParams | undefined;
  let resolveReviewPosted!: () => void;
  const reviewPosted = new Promise<void>((resolve) => { resolveReviewPosted = resolve; });
  const slackApiServer = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += String(chunk);
    response.setHeader("content-type", "application/json");
    if (request.url === "/api/chat.postMessage") {
      postedReview = new URLSearchParams(body);
      response.end(JSON.stringify({ ok: true, channel: "U2222222222", ts: "1710000002.000001" }));
      resolveReviewPosted();
      return;
    }
    response.statusCode = 404;
    response.end(JSON.stringify({ ok: false, error: "unknown_method" }));
  });
  await new Promise<void>((resolve) => slackApiServer.listen(0, "127.0.0.1", resolve));
  const slackApiPort = (slackApiServer.address() as AddressInfo).port;

  let responseBody = "";
  let resolveResponse!: () => void;
  const responseReceived = new Promise<void>((resolve) => { resolveResponse = resolve; });
  const responseServer = createServer(async (request, response) => {
    for await (const chunk of request) responseBody += String(chunk);
    response.writeHead(200);
    response.end("ok");
    resolveResponse();
  });
  await new Promise<void>((resolve) => responseServer.listen(0, "127.0.0.1", resolve));
  const responsePort = (responseServer.address() as AddressInfo).port;

  const app = createKnowledgeExpiryApp({
    SLACK_BOT_TOKEN: "xoxb-test",
    SLACK_SIGNING_SECRET: signingSecret,
    NODE_ENV: "test",
    PORT: 3000,
    LOG_LEVEL: "error",
  }, {
    verificationStore: store,
    slackApiUrl: `http://127.0.0.1:${slackApiPort}/api/`,
    authorize: async () => ({
      botToken: "xoxb-test",
      botId: "B1234567890",
      botUserId: "U9999999999",
      teamId: "T1234567890",
    }),
  });
  const appServer = await app.start(0);

  try {
    const payload = {
      type: "block_actions",
      team: { id: "T1234567890" },
      user: { id: "U1234567890" },
      api_app_id: "A1234567890",
      channel: { id: "D1234567890" },
      container: { type: "message", message_ts: "1710000001.000001", channel_id: "D1234567890" },
      trigger_id: "trigger",
      response_url: `http://127.0.0.1:${responsePort}/response`,
      message: { blocks: originalBlocks },
      actions: [{
        type: "users_select",
        action_id: OWNER_SELECT_ACTION_ID,
        block_id: ownerSelectBlockId({
          workspaceId: "T1234567890",
          questionKey,
          requesterUserId: "U1234567890",
          nonce: "abcdefghijk",
          issuedAt,
        }, signingSecret),
        action_ts: "1710000002.000001",
        selected_user: "U2222222222",
      }],
    };
    const encodedBody = `payload=${encodeURIComponent(JSON.stringify(payload))}`;
    const timestamp = String(Math.floor(Date.now() / 1_000));
    const appPort = (appServer.address() as AddressInfo).port;
    const response = await fetch(`http://127.0.0.1:${appPort}/slack/events`, {
      method: "POST",
      headers: signedSlackHeaders(encodedBody, timestamp),
      body: encodedBody,
    });
    assert.equal(response.status, 200);
    await Promise.all([
      waitFor(reviewPosted, "owner review DM"),
      waitFor(responseReceived, "owner selection response"),
    ]);

    assert.ok(postedReview);
    assert.equal(postedReview.get("channel"), "U2222222222");
    assert.match(postedReview.get("text") ?? "", /Please verify this KnowledgeExpiry result/);
    const reviewBlocks = JSON.parse(postedReview.get("blocks") ?? "[]") as Array<Record<string, unknown>>;
    const serializedBlocks = JSON.stringify(reviewBlocks);
    assert.match(serializedBlocks, /Knowledge verification request/);
    assert.match(serializedBlocks, /Who owns vendor onboarding/);
    assert.match(serializedBlocks, /approved vendor-onboarding checklist/);
    assert.doesNotMatch(serializedBlocks, /unsafe-original-action|untrusted/);
    assert.match(responseBody, /Confirmation requested from <@U2222222222>/);

    const decision = await store.findLatest({
      workspaceId: "T1234567890",
      questionKey,
    });
    assert.equal(decision.outcome, "not_found");

    const reviewActionBlock = reviewBlocks.find(({ type }) => type === "actions") as {
      elements?: Array<{ action_id?: string; value?: string }>;
    } | undefined;
    const reviewButtons = reviewActionBlock?.elements ?? [];
    assert.ok(reviewButtons.length > 0);
    for (const button of reviewButtons) {
      const parsed = parseFreshnessActionValue(button.action_id, button.value, {
        signingSecret,
        workspaceId: "T1234567890",
        now: Date.now(),
      });
      assert.equal(parsed.questionKey, questionKey);
      assert.equal(parsed.requesterUserId, "U1234567890");
      assert.equal(parsed.ownerUserId, "U2222222222");
    }
  } finally {
    await app.stop();
    await Promise.all([
      new Promise<void>((resolve, reject) => slackApiServer.close((error) => error ? reject(error) : resolve())),
      new Promise<void>((resolve, reject) => responseServer.close((error) => error ? reject(error) : resolve())),
    ]);
  }
});

test("a signed button action validates trusted context and persists the decision", async () => {
  const store = new InMemoryVerificationStore({
    now: () => new Date("2026-07-13T22:00:00.000Z"),
  });
  const questionKey = questionKeyFor("What is our current production deployment process?");

  let responseBody = "";
  let resolveResponse!: () => void;
  const responseReceived = new Promise<void>((resolve) => { resolveResponse = resolve; });
  const responseServer = createServer(async (request, response) => {
    for await (const chunk of request) responseBody += String(chunk);
    response.writeHead(200);
    response.end("ok");
    resolveResponse();
  });
  await new Promise<void>((resolve) => responseServer.listen(0, "127.0.0.1", resolve));
  const responsePort = (responseServer.address() as AddressInfo).port;

  const app = createKnowledgeExpiryApp({
    SLACK_BOT_TOKEN: "xoxb-test",
    SLACK_SIGNING_SECRET: signingSecret,
    NODE_ENV: "test",
    PORT: 3000,
    LOG_LEVEL: "error",
  }, {
    verificationStore: store,
    authorize: async () => ({
      botToken: "xoxb-test",
      botId: "B1234567890",
      botUserId: "U9999999999",
      teamId: "T1234567890",
    }),
  });
  const appServer = await app.start(0);

  try {
    const actionValue = encodeFreshnessActionValue("mark_still_current", {
      workspaceId: "T1234567890",
      questionKey,
      requesterUserId: "U1234567890",
      ownerUserId: "U2222222222",
      nonce: "abcdefghijk",
      issuedAt: Math.floor(Date.now() / 1_000),
    }, signingSecret);
    const payload = {
      type: "block_actions",
      team: { id: "T1234567890" },
      user: { id: "U1234567890" },
      api_app_id: "A1234567890",
      channel: { id: "D1234567890" },
      container: { type: "message", message_ts: "1710000001.000001", channel_id: "D1234567890" },
      trigger_id: "trigger",
      response_url: `http://127.0.0.1:${responsePort}/response`,
      actions: [{
        type: "button",
        action_id: FRESHNESS_ACTION_IDS.mark_still_current,
        action_ts: "1710000002.000001",
        value: actionValue,
      }],
    };
    const encodedBody = `payload=${encodeURIComponent(JSON.stringify(payload))}`;
    const timestamp = String(Math.floor(Date.now() / 1_000));
    const appPort = (appServer.address() as AddressInfo).port;
    const response = await fetch(`http://127.0.0.1:${appPort}/slack/events`, {
      method: "POST",
      headers: signedSlackHeaders(encodedBody, timestamp),
      body: encodedBody,
    });
    assert.equal(response.status, 200);

    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        responseReceived,
        new Promise<never>((_, reject) => {
          timeoutId = setTimeout(() => reject(new Error("response timeout")), 2_000);
        }),
      ]);
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
    assert.match(responseBody, /Verified current recorded/);

    const stored = await store.findLatest({
      workspaceId: "T1234567890",
      questionKey,
    });
    assert.equal(stored.outcome, "found");
    if (stored.outcome === "found") {
      assert.equal(stored.record.status, "verified_current");
      assert.equal(stored.record.verifierUserId, "U1234567890");
      assert.deepEqual(Object.keys(stored.record).sort(), [
        "questionKey",
        "status",
        "verifiedAt",
        "verifierUserId",
        "workspaceId",
      ]);
    }
  } finally {
    await app.stop();
    await new Promise<void>((resolve, reject) => responseServer.close((error) => error ? reject(error) : resolve()));
  }
});
