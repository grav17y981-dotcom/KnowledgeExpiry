import type { WebClient } from "@slack/web-api";
import type { SlackEvidence } from "../types.js";
import { deduplicateEvidence, normalizeEvidence } from "./evidence-normalizer.js";

type SearchResponse = {
  results?: {
    messages?: unknown;
  };
};

export async function searchPublicSlackContext(
  client: WebClient,
  queries: string[],
  actionToken: string,
): Promise<SlackEvidence[]> {
  const boundedQueries = [...new Set(queries.map((query) => query.trim()).filter(Boolean))].slice(0, 2);
  if (boundedQueries.length === 0) {
    return [];
  }

  const attempts = await Promise.allSettled(boundedQueries.map(async (query) => {
    const response = (await client.apiCall("assistant.search.context", {
      query,
      action_token: actionToken,
      channel_types: ["public_channel"],
      content_types: ["messages"],
      include_context_messages: true,
      include_bots: false,
      disable_semantic_search: true,
      sort: "timestamp",
      sort_dir: "desc",
      limit: 20,
    })) as SearchResponse;

    return normalizeEvidence(response.results?.messages, query);
  }));

  const matches = attempts
    .filter((attempt): attempt is PromiseFulfilledResult<SlackEvidence[]> => attempt.status === "fulfilled")
    .flatMap((attempt) => attempt.value);

  if (attempts.every((attempt) => attempt.status === "rejected")) {
    // Do not attach raw Slack SDK errors: the application logger may otherwise
    // serialize request metadata. The caller only needs a safe failure signal.
    throw new Error("All bounded Slack Real-Time Search queries failed.");
  }

  return deduplicateEvidence(matches);
}
