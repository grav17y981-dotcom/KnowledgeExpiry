import assert from "node:assert/strict";
import test from "node:test";
import type { WebClient } from "@slack/web-api";
import { searchPublicSlackContext } from "../src/services/real-time-search.js";

test("uses bounded timestamp-sorted RTS calls and combines old and replacement guidance", async () => {
  const calls: Array<{ method: string; args: Record<string, unknown> }> = [];
  const client = {
    apiCall: async (method: string, args: Record<string, unknown>) => {
      calls.push({ method, args });
      const query = args.query;
      return {
        ok: true,
        results: {
          messages: query === "production deployed" ? [{
              channel_id: "C1",
              message_ts: "1710000000.000001",
              author_user_id: "U2",
              content: "Starting today, production is deployed through Vercel. The Heroku pipeline has been retired.",
            }] : [{
              channel_id: "C1",
              message_ts: "1700000000.000001",
              author_user_id: "U1",
              content: "Production deployments are handled through Heroku.",
            }],
        },
      };
    },
  } as unknown as WebClient;

  const evidence = await searchPublicSlackContext(client, ["production", "production deployed", "ignored third query"], "action-token");

  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map(({ args }) => args.query), ["production", "production deployed"]);
  assert.ok(calls.every(({ method }) => method === "assistant.search.context"));
  assert.ok(calls.every(({ args }) => args.sort === "timestamp"));
  assert.ok(calls.every(({ args }) => args.sort_dir === "desc"));
  assert.ok(calls.every(({ args }) => args.limit === 20));
  assert.equal(evidence.length, 2);
  assert.match(evidence[0]?.text ?? "", /Heroku/);
  assert.match(evidence[1]?.text ?? "", /Vercel/);
});

test("does not call Slack when no deterministic query was generated", async () => {
  let called = false;
  const client = {
    apiCall: async () => {
      called = true;
      return { ok: true };
    },
  } as unknown as WebClient;

  const evidence = await searchPublicSlackContext(client, [], "action-token");

  assert.equal(called, false);
  assert.deepEqual(evidence, []);
});

test("retains successful evidence when one bounded Slack query fails", async () => {
  const client = {
    apiCall: async (_method: string, args: Record<string, unknown>) => {
      if (args.query === "first") {
        throw new Error("synthetic first-query failure");
      }

      return {
        ok: true,
        results: {
          messages: [{
            channel_id: "C1",
            message_ts: "1710000000.000001",
            author_user_id: "U1",
            content: "Starting today, use the replacement process.",
          }],
        },
      };
    },
  } as unknown as WebClient;

  const evidence = await searchPublicSlackContext(client, ["first", "second"], "action-token");

  assert.equal(evidence.length, 1);
  assert.equal(evidence[0]?.queryMatched, "second");
});

test("throws a safe error when every bounded Slack query fails", async () => {
  const client = {
    apiCall: async () => {
      throw new Error("synthetic Slack SDK details");
    },
  } as unknown as WebClient;

  await assert.rejects(
    searchPublicSlackContext(client, ["first", "second"], "action-token"),
    (error: unknown) => error instanceof Error
      && error.message === "All bounded Slack Real-Time Search queries failed."
      && !error.message.includes("SDK details"),
  );
});
