# Release Validation

Use only fictional guidance in a Slack developer sandbox. Post each example as a separate public-channel message in the listed order, then ask the exact question once in the KnowledgeExpiry **Messages** tab.

## Scenario matrix

| Scenario | Fictional messages | Question | Expected result |
|---|---|---|---|
| Deployment replaced | “Production deployments use Heroku.” Then: “Starting today, production uses Vercel. The Heroku pipeline is retired.” | “What is our current production deployment process?” | **Superseded** with both sources. |
| Request form retired | “Submit laptop requests through the Equipment Request form.” Then: “Use Service Desk now; the old form is no longer monitored.” | “Did our laptop request process change?” | **Superseded** with old and new paths. |
| Owner changed | “Jordan approves purchase requests.” Then: “Priya now owns purchase approvals.” | “Who currently approves purchase requests?” | **Likely outdated** with both owners cited. |
| Explicitly confirmed | “The employee Wi-Fi is Company-Secure.” Then: “Company-Secure remains correct.” | “Is Company-Secure still correct?” | **Likely current** with the confirmation. |
| No newer evidence | “Use the blue intake form for vendor onboarding.” | “Is the blue intake form still current?” | **Needs review** without an invented replacement. |

The names, tools, channels, and instructions above are examples only. Do not reuse real workspace content in a public test report.

## Automated gate

```bash
npm ci
npm run check
npm test
npm audit --omit=dev --audit-level=high
```

## Result checks

- Exactly one result is posted for one inbound event.
- The status, explanation, and fixed heuristic score agree with the scenario.
- Every shown source opens the intended human-authored synthetic message.
- Bot, join, and unrelated messages are not cited.
- An evidence ID not returned by the current search is rejected.
- Missing evidence produces **Needs review** or **Insufficient evidence**, never a fabricated answer.

## Human verification checks

1. Record a requester decision on a result.
2. Ask the same canonicalized question again.
3. Confirm a new Slack search occurs and the live sources remain visible.
4. Confirm the verifier and date appear without restoring old source data from the database.
5. Post newer contradictory evidence and ask again.
6. Confirm the prior decision does not override the newer live evidence.
7. Select a fictional owner, request confirmation, and verify that only the selected user can use the owner-review actions.

## Privacy checks

- `.env` is ignored and absent from `git ls-files` and Git history.
- Database verification rows contain no raw question, topic, reason, source ID, channel ID, message timestamp, permalink, author/suggested-owner ID derived from search, or message text.
- The legacy persistent review-context table is absent after migrations.
- Logs use safe categories and contain no raw Slack payload or provider error.
- Screenshots contain only synthetic data and hide browser/session chrome that could reveal private workspaces.

## Retry checks

Automated tests cover duplicate event IDs, duplicate form-encoded actions, active leases, failed-delivery retries, expired-lease takeover, and completed-delivery retention.

For an authorized deployment you own, the optional live proof requires explicit opt-in and synthetic identifiers:

```powershell
$env:LIVE_DEDUP_PROOF='yes'
npm run proof:dedup-live -- https://YOUR-PROJECT.netlify.app WORKSPACE_ID
Remove-Item Env:LIVE_DEDUP_PROOF
```

Run it only against your own deployment. Never print the Slack signing secret or database URL.
