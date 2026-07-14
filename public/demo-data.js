/**
 * Static fictional fixtures for the public browser-only demo.
 *
 * These examples intentionally contain no workspace identifiers, message links,
 * authentication data, or connection details. They are presentation data only.
 */

export const DEMO_SCENARIOS = Object.freeze([
  Object.freeze({
    id: "deployment-replaced",
    label: "Deployment moved from Heroku to Vercel",
    question: "What is our current production deployment process?",
    status: "Superseded",
    signal: "Strong replacement signal",
    explanation:
      "The newer guidance explicitly retires the Heroku process and names Vercel as its replacement. A human should still verify the operational details before deploying.",
    earlierGuidance: Object.freeze({
      message:
        "Production deployments are handled through Heroku. Run the production deploy command after merging into the main branch.",
      sourceLabel: "Fictional source · #engineering · January 8, 2026",
    }),
    newerEvidence: Object.freeze({
      message:
        "Starting today, production is deployed through Vercel. The Heroku pipeline has been retired; do not use the older instructions.",
      sourceLabel: "Fictional source · #engineering · February 3, 2026",
    }),
  }),
  Object.freeze({
    id: "approval-owner-changed",
    label: "Purchase approval owner changed",
    question: "Who currently approves purchase requests?",
    status: "Likely outdated",
    signal: "Strong change signal",
    explanation:
      "A newer announcement says Priya now owns purchase approvals after Jordan changed departments. The ownership change is strong evidence, but the responsible team should confirm it.",
    earlierGuidance: Object.freeze({
      message: "Jordan approves purchase requests before they are sent to Finance.",
      sourceLabel: "Fictional source · #operations · March 10, 2026",
    }),
    newerEvidence: Object.freeze({
      message:
        "Since Jordan moved to another department, Priya now owns purchase approvals and is the contact for exceptions.",
      sourceLabel: "Fictional source · #operations · April 2, 2026",
    }),
  }),
  Object.freeze({
    id: "process-confirmed-current",
    label: "Older Wi-Fi guidance confirmed current",
    question: "Is Company-Secure still the correct employee Wi-Fi network?",
    status: "Likely current",
    signal: "Supporting confirmation found",
    explanation:
      "The newer message explicitly confirms the existing network guidance and says no change is planned. This supports the older instruction without turning it into a guarantee.",
    earlierGuidance: Object.freeze({
      message: "Employees should connect office devices to the Company-Secure Wi-Fi network.",
      sourceLabel: "Fictional source · #help-desk · May 6, 2026",
    }),
    newerEvidence: Object.freeze({
      message:
        "Company-Secure remains the correct employee Wi-Fi network. No network-name change is planned this quarter.",
      sourceLabel: "Fictional source · #help-desk · June 1, 2026",
    }),
  }),
  Object.freeze({
    id: "evidence-incomplete",
    label: "Vendor onboarding evidence is incomplete",
    question: "Is the blue intake form for vendor onboarding still current?",
    status: "Needs review",
    signal: "Incomplete or conflicting evidence",
    explanation:
      "The newer message shows that the process is being reviewed, but it neither confirms the blue form nor provides a replacement. KnowledgeExpiry leaves the decision with a human owner.",
    earlierGuidance: Object.freeze({
      message: "Use the blue intake form when starting vendor onboarding.",
      sourceLabel: "Fictional source · #procurement · February 14, 2026",
    }),
    newerEvidence: Object.freeze({
      message:
        "The vendor-onboarding workflow is under review. The procurement team will publish finalized instructions after the review.",
      sourceLabel: "Fictional source · #procurement · March 18, 2026",
    }),
  }),
  Object.freeze({
    id: "guidance-conflicts",
    label: "Expense guidance conflicts",
    question: "Where should contractors submit travel expenses?",
    status: "Needs review",
    signal: "Incomplete or conflicting evidence",
    explanation:
      "Two recent messages give different destinations and neither clearly supersedes the other. The evidence is conflicting, so an accountable owner must resolve it.",
    earlierGuidance: Object.freeze({
      message: "Contractors should submit travel expenses through the Expenses portal.",
      sourceLabel: "Fictional source · #finance-help · April 11, 2026",
    }),
    newerEvidence: Object.freeze({
      message:
        "Contractor travel expenses should be emailed to the Finance intake address using the spreadsheet template.",
      sourceLabel: "Fictional source · #contractor-support · April 13, 2026",
    }),
  }),
]);

export function getDemoScenarioById(id) {
  return DEMO_SCENARIOS.find((scenario) => scenario.id === id);
}
