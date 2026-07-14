import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { handleSlackBackgroundGate } from "../src/platform/netlify-background-gate.js";
import { handleSlackIngress } from "../src/platform/netlify-slack-ingress.js";
import { createKnowledgeExpiryApp } from "../src/app.js";
import { BoltBackgroundReceiver } from "../src/platform/bolt-background-receiver.js";
import { handleNetlifySlackBackground } from "../src/platform/netlify-background-handler.js";
import { InMemorySlackEventDeduplicationStore } from "../src/services/slack-event-deduplication-store.js";
import { InMemoryVerificationStore } from "../src/services/verification-store.js";

const signingSecret = "test-slack-signing-secret";
const backgroundSecret = "test-background-secret-at-least-32-characters";
const now = 1_800_000_000_000;

function signedHeaders(body: string): Record<string, string> {
  const timestamp = String(now / 1_000);
  return {
    "content-type": "application/json",
    "x-slack-request-timestamp": timestamp,
    "x-slack-signature": `v0=${createHmac("sha256", signingSecret)
      .update(`v0:${timestamp}:${body}`)
      .digest("hex")}`,
  };
}

test("signed Slack event completes through Netlify edge, queue gate, background Bolt, and Slack API", async () => {
  const searchRequests: URLSearchParams[] = [];
  const statusRequests: URLSearchParams[] = [];
  let postedMessage: URLSearchParams | undefined;
  let resolveMessagePosted!: () => void;
  const messagePosted = new Promise<void>((resolve) => { resolveMessagePosted = resolve; });
  const slackApiServer = createServer(async (request, response) => {
    let requestBody = "";
    for await (const chunk of request) requestBody += String(chunk);
    const fields = new URLSearchParams(requestBody);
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
              message_ts: "1710000000.000002",
              author_user_id: "UVERCEL",
              permalink: "https://example.slack.com/archives/CENGINEERING/p1710000000000002",
              content: "Starting today, production is deployed through Vercel. The Heroku pipeline has been retired. Please do not use the older Heroku instructions.",
            },
            {
              channel_id: "CENGINEERING",
              message_ts: "1710000000.000001",
              author_user_id: "UHEROKU",
              permalink: "https://example.slack.com/archives/CENGINEERING/p1710000000000001",
              content: "Production deployments are handled through Heroku. Run npm run deploy:prod after merging into main.",
            },
          ],
        },
      }));
      return;
    }

    if (request.url === "/api/chat.postMessage") {
      postedMessage = fields;
      response.end(JSON.stringify({ ok: true, channel: fields.get("channel"), ts: "1710000001.000001" }));
      resolveMessagePosted();
      return;
    }

    response.statusCode = 404;
    response.end(JSON.stringify({ ok: false, error: "unknown_method" }));
  });
  await new Promise<void>((resolve) => slackApiServer.listen(0, "127.0.0.1", resolve));
  const slackApiPort = (slackApiServer.address() as AddressInfo).port;

  const receiver = new BoltBackgroundReceiver();
  createKnowledgeExpiryApp({
    SLACK_BOT_TOKEN: "xoxb-test",
    SLACK_SIGNING_SECRET: signingSecret,
    NODE_ENV: "test",
    PORT: 3000,
    LOG_LEVEL: "error",
  }, {
    receiver,
    externallyDeduplicated: true,
    verificationStore: new InMemoryVerificationStore(),
    slackApiUrl: `http://127.0.0.1:${slackApiPort}/api/`,
    authorize: async () => ({
      botToken: "xoxb-test",
      botId: "B123",
      botUserId: "U999",
      teamId: "T123",
    }),
  });
  const runtime = {
    receiver,
    deduplicationStore: new InMemorySlackEventDeduplicationStore(),
  };

  try {
    const payload = JSON.stringify({
      type: "event_callback",
      team_id: "T123",
      event_id: "EvNetlifyEndToEnd",
      event: {
        type: "message",
        channel_type: "im",
        channel: "D123",
        user: "U123",
        text: "What is our current production deployment process?",
        ts: "1710000000.000003",
        action_token: "test-action-token",
      },
    });
    let queuedRequest: Request | undefined;
    const ingressResponse = await handleSlackIngress(
      new Request("https://knowledge-expiry.netlify.app/slack/events", {
        method: "POST",
        headers: signedHeaders(payload),
        body: payload,
      }),
      {
        signingSecret,
        backgroundSecret,
        now: () => now,
        fetch: async (input, init) => handleSlackBackgroundGate(
          new Request(input, init),
          {
            next: async (request) => {
              queuedRequest = request;
              return new Response("", { status: 202 });
            },
          },
          { backgroundSecret, now: () => now },
        ),
      },
    );

    assert.equal(ingressResponse.status, 200);
    assert.equal(searchRequests.length, 0, "no slow Slack work may run before the edge acknowledgement");
    assert.ok(queuedRequest);

    assert.equal(
      await handleNetlifySlackBackground(queuedRequest, {
        backgroundSecret,
        now: () => now,
        getRuntime: async () => runtime,
      }),
      "processed",
    );
    await messagePosted;

    assert.equal(statusRequests.length, 1);
    assert.equal(searchRequests.length, 2);
    assert.ok(postedMessage);
    assert.equal(postedMessage.get("channel"), "D123");
    assert.match(postedMessage.get("text") ?? "", /^superseded:/u);
    const blocks = postedMessage.get("blocks") ?? "";
    assert.match(blocks, /original: Production deployments are handled through Heroku/u);
    assert.match(blocks, /replacement: Starting today, production is deployed through Vercel/u);
  } finally {
    await new Promise<void>((resolve, reject) => {
      slackApiServer.close((error) => error ? reject(error) : resolve());
    });
  }
});
