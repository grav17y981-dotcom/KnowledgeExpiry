import { loadConfig } from "./config.js";
import { createKnowledgeExpiryApp } from "./app.js";
import { initializeVerificationStore } from "./services/verification-store-factory.js";

const config = loadConfig();
const { verificationStore, persistenceMode } = await initializeVerificationStore(config);

const app = createKnowledgeExpiryApp(config, { verificationStore });

await app.start(config.PORT);
app.logger.info(`KnowledgeExpiry is running in ${config.SLACK_APP_TOKEN ? "Socket Mode" : "HTTP mode"}.`);
app.logger.info(`Verification persistence mode: ${persistenceMode}.`);
if (persistenceMode === "unavailable") {
  app.logger.warn("Durable verification persistence is unavailable; search remains enabled and verification actions are disabled.");
}
