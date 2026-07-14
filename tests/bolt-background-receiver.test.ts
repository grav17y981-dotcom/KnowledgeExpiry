import assert from "node:assert/strict";
import test from "node:test";
import { App, LogLevel, type Logger } from "@slack/bolt";
import { BoltBackgroundReceiver } from "../src/platform/bolt-background-receiver.js";

function createApp(receiver: BoltBackgroundReceiver): App {
  const logger: Logger = {
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: () => {},
    setLevel: () => {},
    getLevel: () => LogLevel.ERROR,
    setName: () => {},
  };
  return new App({
    receiver,
    signingSecret: "test-signing-secret",
    logLevel: LogLevel.ERROR,
    logger,
    authorize: async ({ teamId, enterpriseId }) => ({
      botToken: "xoxb-test",
      teamId,
      enterpriseId,
      botId: "B123",
      botUserId: "U999",
    }),
  });
}

test("background receiver dispatches an Events API body and observes Bolt auto-ack", async () => {
  const receiver = new BoltBackgroundReceiver();
  createApp(receiver);

  const result = await receiver.dispatch({
    type: "event_callback",
    team_id: "T123",
    event_id: "Ev123",
    event: { type: "reaction_added", user: "U123", reaction: "white_check_mark" },
  }, {
    retryNum: 1,
    retryReason: "http_timeout",
  });

  assert.deepEqual(result, { acknowledged: true });
});

test("background receiver rejects acknowledgement bodies it cannot deliver", async () => {
  const receiver = new BoltBackgroundReceiver();
  const app = createApp(receiver);
  app.action("unsupported_ack_body", async ({ ack }) => {
    const acknowledgeWithBody = ack as unknown as (response: unknown) => Promise<void>;
    await acknowledgeWithBody({ response_action: "clear" });
  });

  await assert.rejects(
    receiver.dispatch({
      type: "block_actions",
      team: { id: "T123" },
      user: { id: "U123" },
      actions: [{ action_id: "unsupported_ack_body", action_ts: "1.2" }],
    }),
    /cannot return an acknowledgement body/u,
  );
});
