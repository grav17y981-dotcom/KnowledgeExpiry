import type { AppConfig } from "../config.js";
import { NeonVerificationStore } from "./neon-verification-store.js";
import {
  InMemoryVerificationStore,
  UnavailableVerificationStore,
  type VerificationStore,
} from "./verification-store.js";

export type VerificationPersistenceMode = "neon" | "memory" | "unavailable";

export type VerificationStoreRuntime = {
  verificationStore: VerificationStore;
  persistenceMode: VerificationPersistenceMode;
};

/**
 * Builds the metadata-only verification store for both long-lived and queued
 * runtimes. Production remains fail-open for search when Neon is unavailable,
 * while verification controls correctly report that nothing was persisted.
 */
export async function initializeVerificationStore(
  config: AppConfig,
): Promise<VerificationStoreRuntime> {
  if (config.DATABASE_URL) {
    const neonStore = NeonVerificationStore.fromDatabaseUrl(config.DATABASE_URL);
    try {
      await neonStore.initialize();
      return { verificationStore: neonStore, persistenceMode: "neon" };
    } catch {
      return {
        verificationStore: new UnavailableVerificationStore("temporarily_unavailable"),
        persistenceMode: "unavailable",
      };
    }
  }

  if (config.NODE_ENV === "production") {
    return {
      verificationStore: new UnavailableVerificationStore("not_configured"),
      persistenceMode: "unavailable",
    };
  }

  return {
    verificationStore: new InMemoryVerificationStore(),
    persistenceMode: "memory",
  };
}
