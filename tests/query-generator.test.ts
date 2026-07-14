import assert from "node:assert/strict";
import test from "node:test";
import { generateSearchQueries } from "../src/services/query-generator.js";

test("generates bounded Slack-compatible topic queries for deployment changes", () => {
  const queries = generateSearchQueries("What is our current production deployment process?");

  assert.deepEqual(queries, ["production", "production deployed"]);
  assert.ok(queries.every((query) => !query.includes(" OR ")));
});

test("includes the named old tool when checking a specific instruction", () => {
  const queries = generateSearchQueries("Is the Heroku deployment instruction still current?");

  assert.deepEqual(queries, ["heroku", "production deployed"]);
});

test("generates stable bounded queries for every required synthetic scenario", () => {
  const scenarios = [
    ["Did our laptop request process change?", ["laptop", "laptop requests"]],
    ["Who currently approves purchase requests?", ["purchase", "purchase approvals"]],
    ["Is Company-Secure still the correct Wi-Fi network?", ["company-secure", "wi-fi network"]],
    ["Is the blue intake form for vendor onboarding still current?", ["vendor", "vendor onboarding"]],
  ] as const;

  for (const [question, expected] of scenarios) {
    assert.deepEqual(generateSearchQueries(question), expected);
  }
});

test("keeps the generic fallback to at most two independent keywords", () => {
  assert.deepEqual(generateSearchQueries("Where are customer support escalation notes?"), ["customer", "support"]);
});

test("does not generate queries for empty input", () => {
  assert.deepEqual(generateSearchQueries("   "), []);
});
