import assert from "node:assert/strict";
import test from "node:test";
import { createSlackInteractionResponder } from "../src/platform/slack-interaction-responder.js";

test("bounded interaction responder posts normalized JSON only to Slack hooks", async () => {
  let requestBody: string | undefined;
  const responder = createSlackInteractionResponder({
    fetch: async (input, init) => {
      assert.equal(String(input), "https://hooks.slack.com/actions/T123/B123/secret");
      requestBody = String(init?.body);
      return new Response("ok", { status: 200 });
    },
  });

  await responder("https://hooks.slack.com/actions/T123/B123/secret", "Recorded");
  assert.deepEqual(JSON.parse(requestBody ?? ""), { text: "Recorded" });
});

test("bounded interaction responder rejects non-Slack and non-HTTPS URLs", async () => {
  let calls = 0;
  const responder = createSlackInteractionResponder({
    fetch: async () => {
      calls += 1;
      return new Response("ok");
    },
  });

  await assert.rejects(responder("https://example.com/steal", "No"), /not trusted/u);
  await assert.rejects(responder("http://hooks.slack.com/actions/test", "No"), /not trusted/u);
  assert.equal(calls, 0);
});

test("bounded interaction responder aborts a stalled response URL request", async () => {
  const responder = createSlackInteractionResponder({
    timeoutMilliseconds: 10,
    fetch: async (_input, init) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    }),
  });

  await assert.rejects(
    responder("https://hooks.slack.com/actions/T123/B123/secret", { text: "Recorded" }),
    /response failed/u,
  );
});
