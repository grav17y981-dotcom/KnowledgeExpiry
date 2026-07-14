import assert from "node:assert/strict";
import test from "node:test";
import type { KnownBlock } from "@slack/types";
import type { WebClient } from "@slack/web-api";
import { buildFreshnessCard } from "../src/blocks/freshness-card.js";
import { evaluateFreshness } from "../src/services/freshness-rules.js";
import { generateSearchQueries } from "../src/services/query-generator.js";
import { searchPublicSlackContext } from "../src/services/real-time-search.js";

function blockText(block: KnownBlock): string {
  if (block.type !== "section" || !("text" in block) || !block.text) {
    return "";
  }
  return block.text.text;
}

test("attributes the complete Heroku-to-Vercel pipeline to human guidance, not a join event", async () => {
  const client = {
    apiCall: async () => ({
      ok: true,
      results: {
        messages: [
          {
            channel_id: "C-ENGINEERING",
            message_ts: "1710000000.000003",
            author_user_id: "U-VERCEL",
            permalink: "https://example.slack.com/archives/C-ENGINEERING/p1710000000000003",
            content: "Starting today, production is deployed through Vercel. The Heroku pipeline has been retired. Please do not use the older Heroku instructions.",
          },
          {
            channel_id: "C-ENGINEERING",
            message_ts: "1710000000.000002",
            author_user_id: "U-HEROKU",
            permalink: "https://example.slack.com/archives/C-ENGINEERING/p1710000000000002",
            content: "Production deployments are handled through Heroku. Run npm run deploy:prod after merging into main.",
          },
          {
            channel_id: "C-ENGINEERING",
            message_ts: "1710000000.000001",
            author_user_id: "U-JOIN",
            subtype: "channel_join",
            permalink: "https://example.slack.com/archives/C-ENGINEERING/p1710000000000001",
            content: "<@U-JOIN> has joined the channel",
          },
        ],
      },
    }),
  } as unknown as WebClient;
  const question = "What is our current production deployment process?";

  const evidence = await searchPublicSlackContext(client, generateSearchQueries(question), "action-token");
  const result = evaluateFreshness(question, evidence);
  const blocks = buildFreshnessCard(result, evidence);
  const sources = blocks.map(blockText).find((text) => text.startsWith("*Sources*")) ?? "";

  assert.equal(result.status, "superseded");
  assert.match(result.originalGuidance ?? "", /Heroku\. Run npm run deploy:prod/);
  assert.match(result.currentGuidance ?? "", /Vercel.*retired/);
  assert.deepEqual(result.evidence.map(({ role }) => role), ["original", "replacement"]);
  assert.match(sources, /original: Production deployments are handled through Heroku/);
  assert.match(sources, /replacement: Starting today, production is deployed through Vercel/);
  assert.doesNotMatch(sources, /joined the channel/);
});

test("runs all five required synthetic scenarios through query, retrieval, normalization, and classification", async () => {
  type MockMessage = {
    channel_id: string;
    message_ts: string;
    author_user_id: string;
    content: string;
  };
  const scenarios: Array<{
    name: string;
    question: string;
    messages: MockMessage[];
    expectedStatus: string;
    expectedOriginal: RegExp;
    expectedCurrent?: RegExp;
    expectedOwnerName?: string;
  }> = [
    {
      name: "A deployment superseded",
      question: "What is our current production deployment process?",
      messages: [
        {
          channel_id: "C-ENGINEERING",
          message_ts: "1700000000.000001",
          author_user_id: "U1",
          content: "Production deployments are handled through Heroku. Run npm run deploy:prod after merging into main.",
        },
        {
          channel_id: "C-ENGINEERING",
          message_ts: "1710000000.000001",
          author_user_id: "U2",
          content: "Starting today, production is deployed through Vercel. The Heroku pipeline has been retired. Please do not use the older Heroku instructions.",
        },
      ],
      expectedStatus: "superseded",
      expectedOriginal: /Heroku/,
      expectedCurrent: /Vercel/,
    },
    {
      name: "B form retired",
      question: "Did our laptop request process change?",
      messages: [
        {
          channel_id: "C-IT",
          message_ts: "1700000000.000002",
          author_user_id: "U3",
          content: "Submit laptop requests through the Equipment Request Google Form.",
        },
        {
          channel_id: "C-IT",
          message_ts: "1710000000.000002",
          author_user_id: "U4",
          content: "Laptop requests are now submitted through Service Desk. The Google Form is no longer monitored.",
        },
      ],
      expectedStatus: "superseded",
      expectedOriginal: /Google Form/,
      expectedCurrent: /Service Desk/,
    },
    {
      name: "C owner changed",
      question: "Who currently approves purchase requests?",
      messages: [
        {
          channel_id: "C-OPERATIONS",
          message_ts: "1700000000.000003",
          author_user_id: "U-JORDAN",
          content: "Jordan approves purchase requests.",
        },
        {
          channel_id: "C-OPERATIONS",
          message_ts: "1710000000.000003",
          author_user_id: "U-ANNOUNCER",
          content: "Since Jordan moved to another department, Priya now owns purchase approvals.",
        },
      ],
      expectedStatus: "likely_outdated",
      expectedOriginal: /Jordan/,
      expectedCurrent: /Priya/,
      expectedOwnerName: "Priya",
    },
    {
      name: "D still current",
      question: "Is Company-Secure still the correct employee Wi-Fi network?",
      messages: [
        {
          channel_id: "C-IT",
          message_ts: "1700000000.000004",
          author_user_id: "U5",
          content: "The office Wi-Fi network is Company-Secure.",
        },
        {
          channel_id: "C-IT",
          message_ts: "1710000000.000004",
          author_user_id: "U6",
          content: "Company-Secure remains the correct employee Wi-Fi network. No changes are planned.",
        },
      ],
      expectedStatus: "likely_current",
      expectedOriginal: /office Wi-Fi/,
      expectedCurrent: /remains the correct/,
    },
    {
      name: "E insufficient newer evidence",
      question: "Is the blue intake form for vendor onboarding still current?",
      messages: [{
        channel_id: "C-OPERATIONS",
        message_ts: "1700000000.000005",
        author_user_id: "U7",
        content: "Use the blue intake form for vendor onboarding.",
      }],
      expectedStatus: "needs_review",
      expectedOriginal: /blue intake form/,
    },
  ];

  for (const scenario of scenarios) {
    const client = {
      apiCall: async (_method: string, args: Record<string, unknown>) => {
        const queryTerms = String(args.query).toLowerCase().split(/\s+/);
        return {
          ok: true,
          results: {
            messages: scenario.messages.filter((message) => {
              const content = message.content.toLowerCase();
              return queryTerms.every((term) => content.includes(term));
            }),
          },
        };
      },
    } as unknown as WebClient;

    const evidence = await searchPublicSlackContext(client, generateSearchQueries(scenario.question), "action-token");
    const result = evaluateFreshness(scenario.question, evidence);

    assert.equal(result.status, scenario.expectedStatus, scenario.name);
    assert.match(result.originalGuidance ?? "", scenario.expectedOriginal, scenario.name);
    if (scenario.expectedCurrent) {
      assert.match(result.currentGuidance ?? "", scenario.expectedCurrent, scenario.name);
    } else {
      assert.equal(result.currentGuidance, undefined, scenario.name);
    }
    assert.equal(result.suggestedOwnerName, scenario.expectedOwnerName, scenario.name);
  }
});
