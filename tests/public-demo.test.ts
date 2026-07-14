import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

type DemoEvidence = {
  message: string;
  sourceLabel: string;
};

type DemoScenario = {
  id: string;
  label: string;
  question: string;
  status: string;
  signal: string;
  explanation: string;
  earlierGuidance: DemoEvidence;
  newerEvidence: DemoEvidence;
};

type DemoDataModule = {
  DEMO_SCENARIOS: readonly DemoScenario[];
  getDemoScenarioById: (id: string) => DemoScenario | undefined;
};

const publicDirectory = resolve("public");
const demoDataPath = resolve(publicDirectory, "demo-data.js");
const demoControllerPath = resolve(publicDirectory, "demo.js");
const demoDataModule = await import(pathToFileURL(demoDataPath).href) as DemoDataModule;
const { DEMO_SCENARIOS, getDemoScenarioById } = demoDataModule;

const expectedOutcomes = new Map([
  ["deployment-replaced", ["Superseded", "Strong replacement signal"]],
  ["approval-owner-changed", ["Likely outdated", "Strong change signal"]],
  ["process-confirmed-current", ["Likely current", "Supporting confirmation found"]],
  ["evidence-incomplete", ["Needs review", "Incomplete or conflicting evidence"]],
  ["guidance-conflicts", ["Needs review", "Incomplete or conflicting evidence"]],
]);

test("public demo provides exactly five complete and unique fictional scenarios", () => {
  assert.equal(DEMO_SCENARIOS.length, 5);
  assert.equal(new Set(DEMO_SCENARIOS.map(({ id }) => id)).size, 5);
  assert.equal(new Set(DEMO_SCENARIOS.map(({ question }) => question)).size, 5);

  for (const scenario of DEMO_SCENARIOS) {
    assert.match(scenario.id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);

    for (const value of [
      scenario.label,
      scenario.question,
      scenario.status,
      scenario.signal,
      scenario.explanation,
      scenario.earlierGuidance.message,
      scenario.earlierGuidance.sourceLabel,
      scenario.newerEvidence.message,
      scenario.newerEvidence.sourceLabel,
    ]) {
      assert.equal(typeof value, "string");
      assert.ok(value.trim().length > 0, `${scenario.id} has an incomplete field`);
    }

    assert.match(scenario.earlierGuidance.sourceLabel, /^Fictional source · /);
    assert.match(scenario.newerEvidence.sourceLabel, /^Fictional source · /);
    assert.equal(getDemoScenarioById(scenario.id), scenario);
  }

  assert.equal(getDemoScenarioById("missing-scenario"), undefined);
});

test("public demo maps every required scenario to honest statuses and evidence signals", () => {
  assert.deepEqual(new Set(DEMO_SCENARIOS.map(({ status }) => status)), new Set([
    "Superseded",
    "Likely outdated",
    "Likely current",
    "Needs review",
  ]));

  for (const scenario of DEMO_SCENARIOS) {
    assert.deepEqual(
      [scenario.status, scenario.signal],
      expectedOutcomes.get(scenario.id),
      scenario.id,
    );
  }
});

test("public demo modules are browser-only and contain no network or real Slack references", async () => {
  const [dataSource, controllerSource] = await Promise.all([
    readFile(demoDataPath, "utf8"),
    readFile(demoControllerPath, "utf8"),
  ]);
  const combinedSource = `${dataSource}\n${controllerSource}`;

  const networkCapabilities = [
    /\bfetch\s*\(/,
    /\bXMLHttpRequest\b/,
    /\bWebSocket\b/,
    /\bEventSource\b/,
    /\bsendBeacon\b/,
    /\bnavigator\s*\./,
  ];

  for (const capability of networkCapabilities) {
    assert.doesNotMatch(combinedSource, capability);
  }

  assert.doesNotMatch(combinedSource, /https?:\/\//i);
  assert.doesNotMatch(combinedSource, /slack:\/\//i);
  assert.doesNotMatch(combinedSource, /\b[CTUWBGA][A-Z0-9]{8,}\b/);
  assert.doesNotMatch(controllerSource, /\b(?:innerHTML|outerHTML|insertAdjacentHTML)\b/);
  assert.match(controllerSource, /\.textContent\s*=/);
  assert.match(controllerSource, /aria-live/);
});
