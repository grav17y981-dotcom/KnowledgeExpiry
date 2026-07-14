import { createKnowledgeExpiryApp } from "../app.js";
import { loadConfig, type AppConfig } from "../config.js";
import { initializeSlackEventDeduplicationStore } from "../services/slack-event-deduplication-store-factory.js";
import { initializeVerificationStore } from "../services/verification-store-factory.js";
import { BoltBackgroundReceiver } from "./bolt-background-receiver.js";
import { createSlackInteractionResponder } from "./slack-interaction-responder.js";
import type { NetlifyBackgroundRuntime } from "./netlify-background-handler.js";

export type CreateNetlifyBackgroundRuntimeOptions = {
  slackApiUrl?: string;
};

export async function createNetlifyBackgroundRuntime(
  environment: NodeJS.ProcessEnv = process.env,
  options: CreateNetlifyBackgroundRuntimeOptions = {},
): Promise<NetlifyBackgroundRuntime> {
  // Do not require NODE_ENV=production in Netlify build settings: npm would
  // otherwise omit TypeScript devDependencies before the build. The runtime is
  // unambiguously production, so apply that mode here after installation/build.
  const config: AppConfig = loadConfig({ ...environment, NODE_ENV: "production" });
  const [verification, deduplication] = await Promise.all([
    initializeVerificationStore(config),
    initializeSlackEventDeduplicationStore(config),
  ]);
  const receiver = new BoltBackgroundReceiver();

  createKnowledgeExpiryApp(config, {
    receiver,
    externallyDeduplicated: true,
    interactionResponder: createSlackInteractionResponder(),
    verificationStore: verification.verificationStore,
    authorize: async ({ teamId, enterpriseId }) => ({
      botToken: config.SLACK_BOT_TOKEN,
      teamId,
      enterpriseId,
    }),
    slackApiUrl: options.slackApiUrl,
  });

  return {
    receiver,
    deduplicationStore: deduplication.deduplicationStore,
    deduplicationMode: deduplication.deduplicationMode,
  };
}

let defaultRuntimePromise: Promise<NetlifyBackgroundRuntime> | undefined;

/** Cache warm runtime state, but allow a failed cold initialization to retry. */
export function getDefaultNetlifyBackgroundRuntime(): Promise<NetlifyBackgroundRuntime> {
  if (!defaultRuntimePromise) {
    defaultRuntimePromise = createNetlifyBackgroundRuntime()
      .then((runtime) => {
        // A transient Neon cold-start failure must not pin this warm instance to
        // process-local deduplication forever. Retry initialization next event.
        if (runtime.deduplicationMode === "memory") defaultRuntimePromise = undefined;
        return runtime;
      })
      .catch((error: unknown) => {
        defaultRuntimePromise = undefined;
        throw error;
      });
  }
  return defaultRuntimePromise;
}
