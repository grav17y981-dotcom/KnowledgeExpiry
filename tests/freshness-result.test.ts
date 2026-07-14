import assert from "node:assert/strict";
import test from "node:test";
import { validateFreshnessResult } from "../src/schemas/freshness-result.js";

const evidence = [{ id: "C-ENGINEERING:1710000000.000001" }];
const validResult = {
  topic: "What is our deployment process?",
  status: "superseded",
  confidence: 0.91,
  originalGuidance: "Deploy through Heroku.",
  currentGuidance: "Deploy through Vercel.",
  reason: "A newer message explicitly replaced the earlier guidance.",
  evidence: [{ sourceId: evidence[0]!.id, role: "replacement" }],
};

test("accepts a strict source-backed freshness result", () => {
  assert.deepEqual(validateFreshnessResult(validResult, evidence), validResult);
});

test("rejects invalid statuses, confidence, extra fields, and unknown sources", () => {
  assert.throws(() => validateFreshnessResult({ ...validResult, status: "fresh" }, evidence));
  assert.throws(() => validateFreshnessResult({ ...validResult, confidence: 2 }, evidence));
  assert.throws(() => validateFreshnessResult({ ...validResult, hiddenReasoning: "no" }, evidence));
  assert.throws(() => validateFreshnessResult({
    ...validResult,
    evidence: [{ sourceId: "C-OTHER:1", role: "replacement" }],
  }, evidence), /unknown evidence ID/i);
});
