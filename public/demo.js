import { DEMO_SCENARIOS, getDemoScenarioById } from "./demo-data.js";

const ELEMENT_IDS = Object.freeze({
  form: "demo-controls",
  select: "demo-scenario",
  run: "run-sample-check",
  reset: "reset-sample-check",
  output: "demo-output",
  empty: "demo-empty",
  liveStatus: "demo-live-status",
  question: "demo-question",
  status: "demo-status",
  signal: "demo-signal",
  explanation: "demo-explanation",
  earlierGuidance: "demo-earlier-guidance",
  earlierSource: "demo-earlier-source",
  newerEvidence: "demo-newer-evidence",
  newerSource: "demo-newer-source",
});

function getRequiredElement(documentRoot, id) {
  const element = documentRoot.getElementById(id);
  return element ?? undefined;
}

function setText(documentRoot, id, value) {
  const element = getRequiredElement(documentRoot, id);
  if (element) {
    element.textContent = value;
  }
}

function createScenarioOptions(documentRoot, select) {
  select.replaceChildren();

  const placeholder = documentRoot.createElement("option");
  placeholder.value = "";
  placeholder.textContent = "Choose a fictional question";
  placeholder.disabled = true;
  placeholder.selected = true;
  select.append(placeholder);

  for (const scenario of DEMO_SCENARIOS) {
    const option = documentRoot.createElement("option");
    option.value = scenario.id;
    option.textContent = scenario.question;
    select.append(option);
  }
}

function clearOutput(documentRoot) {
  for (const id of [
    ELEMENT_IDS.question,
    ELEMENT_IDS.status,
    ELEMENT_IDS.signal,
    ELEMENT_IDS.explanation,
    ELEMENT_IDS.earlierGuidance,
    ELEMENT_IDS.earlierSource,
    ELEMENT_IDS.newerEvidence,
    ELEMENT_IDS.newerSource,
  ]) {
    setText(documentRoot, id, "");
  }
}

export function renderDemoScenario(documentRoot, scenario) {
  setText(documentRoot, ELEMENT_IDS.question, scenario.question);
  setText(documentRoot, ELEMENT_IDS.status, scenario.status);
  setText(documentRoot, ELEMENT_IDS.signal, scenario.signal);
  setText(documentRoot, ELEMENT_IDS.explanation, scenario.explanation);
  setText(documentRoot, ELEMENT_IDS.earlierGuidance, scenario.earlierGuidance.message);
  setText(documentRoot, ELEMENT_IDS.earlierSource, scenario.earlierGuidance.sourceLabel);
  setText(documentRoot, ELEMENT_IDS.newerEvidence, scenario.newerEvidence.message);
  setText(documentRoot, ELEMENT_IDS.newerSource, scenario.newerEvidence.sourceLabel);
}

export function initializeSyntheticDemo(documentRoot) {
  const form = getRequiredElement(documentRoot, ELEMENT_IDS.form);
  const select = getRequiredElement(documentRoot, ELEMENT_IDS.select);
  const runButton = getRequiredElement(documentRoot, ELEMENT_IDS.run);
  const resetButton = getRequiredElement(documentRoot, ELEMENT_IDS.reset);
  const output = getRequiredElement(documentRoot, ELEMENT_IDS.output);
  const empty = getRequiredElement(documentRoot, ELEMENT_IDS.empty);
  const liveStatus = getRequiredElement(documentRoot, ELEMENT_IDS.liveStatus);

  if (!form || !select || !runButton || !resetButton || !output || !empty || !liveStatus) {
    return false;
  }

  liveStatus.setAttribute("role", "status");
  liveStatus.setAttribute("aria-live", "polite");
  liveStatus.setAttribute("aria-atomic", "true");

  createScenarioOptions(documentRoot, select);
  clearOutput(documentRoot);
  output.hidden = true;
  empty.hidden = false;
  runButton.disabled = true;
  resetButton.disabled = true;

  select.addEventListener("change", () => {
    runButton.disabled = !getDemoScenarioById(select.value);
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const scenario = getDemoScenarioById(select.value);
    if (!scenario) {
      liveStatus.textContent = "Choose a fictional question before running the sample check.";
      select.focus();
      return;
    }

    renderDemoScenario(documentRoot, scenario);
    empty.hidden = true;
    output.hidden = false;
    resetButton.disabled = false;
    liveStatus.textContent = `Sample check complete. ${scenario.status}. ${scenario.signal}.`;
  });

  resetButton.addEventListener("click", () => {
    select.value = "";
    clearOutput(documentRoot);
    output.hidden = true;
    empty.hidden = false;
    runButton.disabled = true;
    resetButton.disabled = true;
    liveStatus.textContent = "Synthetic demo reset. Choose another fictional question.";
    select.focus();
  });

  return true;
}

export function initializeDisclosureNavigation(documentRoot) {
  const menus = documentRoot.querySelectorAll(".mobile-nav, .resource-menu");
  for (const menu of menus) {
    for (const link of menu.querySelectorAll("a")) {
      link.addEventListener("click", () => menu.removeAttribute("open"));
    }
  }
  return menus.length > 0;
}

function startDemo() {
  initializeSyntheticDemo(document);
  initializeDisclosureNavigation(document);
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", startDemo, { once: true });
  } else {
    startDemo();
  }
}
