import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig } from "../src/config.js";

const required = {
  SLACK_BOT_TOKEN: "xoxb-test",
  SLACK_SIGNING_SECRET: "signing-secret",
};

test("blank optional values are normalized to undefined for HTTP deployments", () => {
  const config = loadConfig({
    ...required,
    SLACK_APP_TOKEN: "",
    NETLIFY_BACKGROUND_SECRET: "",
    DATABASE_URL: "   ",
    APP_BASE_URL: "",
  });

  assert.equal(config.SLACK_APP_TOKEN, undefined);
  assert.equal(config.NETLIFY_BACKGROUND_SECRET, undefined);
  assert.equal(config.DATABASE_URL, undefined);
  assert.equal(config.APP_BASE_URL, undefined);
});

test("non-empty deployment values are retained and validated", () => {
  const config = loadConfig({
    ...required,
    SLACK_APP_TOKEN: "xapp-test",
    NETLIFY_BACKGROUND_SECRET: "a-secure-background-secret-with-32-chars",
    DATABASE_URL: "postgresql://example.invalid/knowledge_expiry",
    APP_BASE_URL: "https://knowledge-expiry.netlify.app",
    NODE_ENV: "production",
    PORT: "8080",
  });

  assert.equal(config.SLACK_APP_TOKEN, "xapp-test");
  assert.equal(config.NETLIFY_BACKGROUND_SECRET, "a-secure-background-secret-with-32-chars");
  assert.equal(config.DATABASE_URL, "postgresql://example.invalid/knowledge_expiry");
  assert.equal(config.APP_BASE_URL, "https://knowledge-expiry.netlify.app");
  assert.equal(config.NODE_ENV, "production");
  assert.equal(config.PORT, 8080);
});

test("invalid base URLs are rejected", () => {
  assert.throws(() => loadConfig({ ...required, APP_BASE_URL: "not-a-url" }));
  assert.throws(() => loadConfig({ ...required, DATABASE_URL: "https://example.com/not-postgres" }));
  assert.throws(() => loadConfig({ ...required, NETLIFY_BACKGROUND_SECRET: "too-short" }));
});
