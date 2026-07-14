import type { AppConfig } from "../config.js";
import { NeonSlackEventDeduplicationStore } from "./neon-slack-event-deduplication-store.js";
import {
  InMemorySlackEventDeduplicationStore,
  type SlackEventDeduplicationStore,
} from "./slack-event-deduplication-store.js";

export type SlackEventDeduplicationMode = "neon" | "memory";

export type SlackEventDeduplicationRuntime = {
  deduplicationStore: SlackEventDeduplicationStore;
  deduplicationMode: SlackEventDeduplicationMode;
};

/**
 * Prefer durable Neon leases. Search can still fail open through a process-local
 * fallback if the database is absent or unavailable, matching the app's stated
 * database-outage behavior while making the reduced duplicate guarantee explicit.
 */
export async function initializeSlackEventDeduplicationStore(
  config: AppConfig,
): Promise<SlackEventDeduplicationRuntime> {
  if (config.DATABASE_URL) {
    const neonStore = NeonSlackEventDeduplicationStore.fromDatabaseUrl(config.DATABASE_URL);
    try {
      await neonStore.initialize();
      return { deduplicationStore: neonStore, deduplicationMode: "neon" };
    } catch {
      // Continue with bounded process-local protection so a database outage does
      // not prevent a source-backed Slack answer from being returned.
    }
  }

  return {
    deduplicationStore: new InMemorySlackEventDeduplicationStore(),
    deduplicationMode: "memory",
  };
}
