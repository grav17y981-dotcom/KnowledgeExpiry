<p align="center">
  <img src="docs/assets/hero.svg" alt="KnowledgeExpiry — source-backed freshness checks for Slack guidance" width="100%" />
</p>

<p align="center">
  <strong>Stop trusting yesterday's answer by accident.</strong><br />
  KnowledgeExpiry searches current Slack evidence, explains what changed, and gives a human the final say.
</p>

<p align="center">
  <a href="https://github.com/grav17y981-dotcom/KnowledgeExpiry/actions/workflows/ci.yml"><img alt="Quality checks" src="https://github.com/grav17y981-dotcom/KnowledgeExpiry/actions/workflows/ci.yml/badge.svg" /></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-5de4c7.svg" /></a>
  <img alt="Node.js 24+" src="https://img.shields.io/badge/Node.js-24%2B-78b86b.svg" />
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-5.9-6f9cff.svg" />
  <img alt="No external AI model required" src="https://img.shields.io/badge/external_AI-required%3A_no-ffd166.svg" />
</p>

<p align="center">
  <a href="https://knowledge-expiry.netlify.app">Project site</a> ·
  <a href="#why-knowledgeexpiry">Why</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="docs/architecture.md">Architecture</a> ·
  <a href="docs/deployment.md">Deployment</a> ·
  <a href="CONTRIBUTING.md">Contributing</a>
</p>

---

> [!IMPORTANT]
> This repository does not provide access to a shared hosted Slack installation. The live Slack app is operated only in a private development sandbox, and the public site uses fictional examples. Anyone who forks or deploys KnowledgeExpiry must create and manage their own Slack app, hosting account, database, credentials, quotas, and any related costs.

## Why KnowledgeExpiry?

Slack search can find an answer without telling you whether that answer is still safe to follow. A retired deployment command, an abandoned request form, or a previous owner can continue to look authoritative simply because the message still exists.

**KnowledgeExpiry adds a trust layer to search.** A user asks a question in the app's Messages tab; the agent retrieves permission-aware public-channel evidence, compares older and newer guidance with explainable rules, cites the sources, and asks a human to verify the outcome when needed.

> Most agents help teams find answers. KnowledgeExpiry asks whether those answers can still be trusted.

## What you get

| Capability | What it means |
|---|---|
| **Live, source-backed search** | Uses Slack Real-Time Search and cites supporting messages when the current search returns them. |
| **Explainable freshness signals** | Detects explicit replacement, direct contradiction, ownership changes, and current confirmations. Age alone never marks guidance stale. |
| **Honest uncertainty** | Returns **Needs review** or **Insufficient evidence** instead of inventing a replacement. |
| **Human verification** | Requesters and explicitly selected reviewers can mark guidance current, superseded, obsolete, or in need of review; automatic owner suggestions must be evidence-backed. |
| **Reusable decisions** | The same canonicalized question triggers a new search and can show a prior verifier, status, and date. |
| **Zero-copy search data** | Real-Time Search results are processed transiently; durable storage excludes retrieved content and source metadata. |

## Freshness at a glance

These labels are deterministic, heuristic evidence-strength signals—not probabilities.

| Signal | Meaning |
|:---:|---|
| 🟢 **Likely current** | Newer evidence explicitly confirms the guidance. |
| ✅ **Verified current** | A human has confirmed the guidance and no newer evidence overrides it. |
| 🟡 **Needs review** | Relevant evidence exists, but there is no decisive confirmation or contradiction. |
| 🟠 **Likely outdated** | A newer message changes the tool, version, or responsible owner. |
| 🔴 **Superseded / obsolete** | Newer evidence explicitly replaces the earlier guidance, or a human marks it obsolete. |
| ⚪ **Insufficient evidence** | There is not enough trustworthy source material to decide. |

## How it works

```mermaid
flowchart LR
    Ask["Ask in Slack"] --> Search["Search public-channel context"]
    Search --> Compare["Normalize and compare evidence"]
    Compare --> Explain["Return status, reason, and sources"]
    Explain --> Verify["Human verifies or requests review"]
    Verify --> Reuse["Reuse metadata on a later question"]
```

The analysis path is deterministic TypeScript—no external AI model or model API key is required. See [Architecture & trust boundaries](docs/architecture.md) for the signed HTTP delivery path, data boundaries, persistence model, and failure behavior.

## A concrete example

Imagine these fictional messages in `#engineering`:

```text
Production deployments are handled through Heroku.

Starting today, production is deployed through Vercel. The Heroku pipeline
has been retired. Please do not use the older Heroku instructions.
```

Ask KnowledgeExpiry:

```text
What is our current production deployment process?
```

The result is **Superseded**. It identifies Heroku as the original guidance, Vercel as the replacement, explains the explicit retirement signal, and links to both Slack messages. A human can then verify that decision for later questions.

## Quick start

### Prerequisites

- Node.js 24 or newer
- A Slack Developer Program sandbox with Agents & AI Apps and Real-Time Search access
- A Slack app created from [`manifest.json`](manifest.json)
- Optional: Neon Postgres for durable verification decisions

### 1. Install

```bash
git clone https://github.com/grav17y981-dotcom/KnowledgeExpiry.git
cd KnowledgeExpiry
npm ci
```

### 2. Configure

Copy [`.env.example`](.env.example) to `.env`, then add values from your Slack app settings:

```text
SLACK_BOT_TOKEN=
SLACK_SIGNING_SECRET=
SLACK_APP_TOKEN=
```

Use `SLACK_APP_TOKEN` for local Socket Mode. Never commit `.env`; the repository ignores it by default.

### 3. Run

```bash
npm run dev
```

Open the app's Slack **Messages** tab and ask a freshness question. For a hosted signed-HTTP deployment with durable persistence, follow the [deployment guide](docs/deployment.md).

## Configuration

| Variable | Required | Purpose |
|---|:---:|---|
| `SLACK_BOT_TOKEN` | Yes | Calls Slack APIs as the bot. |
| `SLACK_SIGNING_SECRET` | Yes | Verifies incoming Slack HTTP requests. |
| `SLACK_APP_TOKEN` | Local only | Enables Socket Mode; leave unset for hosted HTTP delivery. |
| `NETLIFY_BACKGROUND_SECRET` | Netlify only | Authenticates the internal Edge-to-Background handoff; use at least 32 random characters. |
| `DATABASE_URL` | Production verification | Neon Postgres connection URL for minimal verification-decision persistence. |
| `APP_BASE_URL` | Manifest generation | HTTPS origin used by `npm run manifest:http`. |
| `NODE_ENV` | Recommended | `development`, `test`, or `production`. |
| `PORT` | Optional | Local HTTP port; defaults to `3000`. |
| `LOG_LEVEL` | Optional | `debug`, `info`, `warn`, or `error`. |

Blank optional values are normalized safely. Without `DATABASE_URL`, search still works, but production verification actions are disabled rather than pretending a decision was saved.

## Quality checks

```bash
npm test
npm run check
npm audit --omit=dev --audit-level=high
```

The suite exercises retrieval, evidence attribution, freshness rules, schema validation, interactive-action tampering, workspace isolation, persistence, signed HTTP requests, retry leases, delivery deduplication, and an end-to-end Netlify-to-Bolt path.

## Privacy and safety

- Search is restricted to public-channel messages that the Slack installation can access.
- Data returned by Slack Real-Time Search—including message text, source IDs, channel IDs, timestamps, permalinks, and derived owner IDs—is not written to the database.
- Verification decisions use a 90-day logical retention window. Active stores delete expired rows during initialization, reads, and writes; deployments that require wall-clock deletion while idle should schedule the cleanup query in the deployment guide.
- Slack tokens, signing secrets, internal handoff secrets, and database credentials remain environment variables.
- Authenticated action context stays within Slack interactions and is not copied into durable review-context storage.
- Owner-review messages are sent only after an explicit user action.
- Search fails safely: partial results are retained, total search failure produces a retry message, and missing persistence never masquerades as a saved decision.
- The Slack manifest requests only `assistant:write`, `chat:write`, `im:history`, and `search:read.public`.

Please report security concerns privately according to [SECURITY.md](SECURITY.md). Do not open a public issue containing a vulnerability or secret.

## Honest limitations

- Query generation is deliberately bounded and keyword-based; relevant messages can be missed.
- Evidence-strength labels are heuristic signals, not calibrated probabilities.
- Verification reuse applies only to the same canonicalized question (case, whitespace, and trailing punctuation are normalized); it is not semantic matching.
- KnowledgeExpiry evaluates the evidence Slack returns. It cannot guarantee organizational truth or replace an accountable human owner.
- This is a single-workspace reference deployment, not a marketplace-ready multi-tenant OAuth product.
- Signed interactive actions are workspace-scoped and expire, but one-time action-nonce consumption is not yet implemented; replay hardening remains future work.
- Durable cross-invocation deduplication depends on the verification database. During a database outage, processing continues with explicitly degraded process-local protection so valid Slack events are not silently dropped.

## Project status

KnowledgeExpiry is a working hackathon MVP and reference implementation. It is suitable for synthetic demos and continued development, but it is **not** a compliance product and should not make irreversible operational decisions without human review.

## Documentation

- [Architecture & trust boundaries](docs/architecture.md)
- [Deployment guide](docs/deployment.md)
- [Release validation checklist](docs/validation.md)
- [Three-minute demo script](docs/demo-script.md)
- [Contributing guide](CONTRIBUTING.md)
- [Security policy](SECURITY.md)

## Contributing

Issues and pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md), keep examples synthetic, and never include workspace content or credentials in fixtures, logs, screenshots, or bug reports.

## License

Released under the [MIT License](LICENSE).
