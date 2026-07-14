# Architecture and Trust Boundaries

KnowledgeExpiry is a Slack-native freshness-checking pipeline. It retrieves public-channel evidence only when a user asks a question, evaluates that evidence in memory, renders a source-backed result in Slack, and keeps the durable data model deliberately smaller than the retrieval result.

## System overview

```mermaid
flowchart LR
  subgraph Slack[Slack workspace]
    User[User]
    UI[Messages tab and Block Kit]
    RTS[Real-Time Search API]
  end

  subgraph Runtime[KnowledgeExpiry runtime]
    Ingress[Signed request ingress]
    Search[Bounded query generator]
    Normalize[Evidence normalizer]
    Rules[Deterministic freshness rules]
    Validate[Runtime result validation]
    Actions[Authenticated action context]
  end

  subgraph Store[Neon Postgres]
    Decision[(Verification decision)]
    Delivery[(Delivery lease)]
  end

  User --> UI --> Ingress
  Ingress --> Search --> RTS
  RTS -->|transient results| Normalize --> Rules --> Validate --> UI
  UI -->|signed interaction| Actions
  Actions -->|question key, status, verifier, time| Decision
  Ingress --> Delivery
  Decision -->|prior decision metadata| Rules
```

## Request lifecycle

1. A Slack user asks a question in the app's Messages tab.
2. Slack includes a short-lived action token in the signed event.
3. KnowledgeExpiry creates at most two bounded keyword queries.
4. `assistant.search.context` retrieves public-message evidence for the current interaction.
5. The app normalizes, filters, and deduplicates the results in memory.
6. Deterministic rules classify explicit replacement, ownership change, tool/version contradiction, current confirmation, uncertainty, or insufficient evidence.
7. Zod validates the result against the exact evidence returned by that request.
8. A Block Kit card displays the status, explanation, heuristic score, and live source links.
9. A requester may record a decision directly or explicitly select a reviewer. Any owner suggested automatically by the analysis must be backed by current evidence.
10. A later instance of the same canonicalized question performs a new Slack search before displaying prior verification metadata.

## Data boundaries

### Transient processing only

The following values are used only to answer the active Slack interaction and are not written to Neon:

- Real-Time Search result text;
- source IDs, channel IDs, message timestamps, and permalinks returned by search;
- author IDs or suggested owners derived from search;
- normalized evidence and the derived explanation;
- source-backed result blocks passed between Slack interactions.

This boundary follows Slack's [Real-Time Search data-privacy requirement](https://docs.slack.dev/apis/web-api/real-time-search-api/#data-privacy): retrieved data is processed for the user's current request, not copied into an external knowledge store.

### Durable verification decision

The verification store contains only the minimum data needed to remember that a human made a decision:

- Slack workspace ID;
- a one-way key for the canonicalized user question;
- human-selected freshness status;
- verifier's Slack user ID;
- verification timestamp.

The raw question, topic, reason, Slack search evidence, and source references are excluded. When a later question is asked, Slack is searched again; the database cannot recreate or display old source content by itself.

Verification decisions have a 90-day logical retention window. The store ignores expired decisions and deletes expired rows during initialization, reads, and writes. An idle database may retain an expired physical row until its next store operation, so deployments with a strict wall-clock deletion requirement should run the scheduled cleanup described in the deployment guide.

### Durable delivery lease

The Netlify transport stores workspace-scoped delivery IDs, lease state, attempt counts, and timestamps so Slack retries do not repeat completed side effects. Completed claims expire automatically. No request body, message text, token, or search result is stored in this table.

## Deployment paths

### Local Socket Mode

The Bolt app connects directly to Slack with `SLACK_APP_TOKEN`. Verification decisions use the process-local store unless a database is explicitly configured. This mode is intended for development.

### Hosted signed HTTP mode

```mermaid
sequenceDiagram
  participant S as Slack
  participant E as Netlify Edge ingress
  participant G as Internal HMAC gate
  participant B as Background worker
  participant N as Neon

  S->>E: Signed event or interaction
  E->>E: Verify Slack signature and timestamp
  E->>G: HMAC-authenticated envelope
  G->>B: Accepted background invocation
  E-->>S: HTTP 200 after queue acceptance
  B->>B: Verify internal envelope again
  B->>N: Claim delivery lease
  B->>S: Search and post result
  B->>N: Mark delivery complete
```

The public Edge route verifies Slack before acknowledging the request. A separate HMAC protects the Edge-to-Background handoff, and the background worker verifies the envelope again before Bolt processes it. The worker uses a workspace-scoped delivery lease to suppress completed retries.

## Safety invariants

- Search is limited to `public_channel` messages and bot results are excluded.
- At most two queries and 20 results per query are requested.
- Semantic search is disabled; behavior is deterministic and testable.
- Age alone never marks guidance outdated.
- Every cited source ID must exist in the current retrieval result.
- Automatic owner suggestions are accepted only when supported by current evidence; a requester may also explicitly select a reviewer.
- Interactive action context is authenticated and scoped to the Slack workspace and intended actor.
- A prior verification never fabricates stored sources; current Slack evidence stays in control.
- Partial search success preserves useful evidence; total failure returns a safe retry message.
- Raw provider errors and request payloads are not logged.
- Ambiguous Slack message writes are not replayed automatically.

## Known limitations

- Query generation is intentionally small and tuned for a reference set of operational questions.
- Evidence-strength labels are heuristic signals, not calibrated probabilities.
- Search can miss relevant messages; KnowledgeExpiry evaluates only the evidence Slack returns.
- The same canonicalized question means case, whitespace, and trailing punctuation differences are ignored. It is not semantic question matching.
- This repository is a single-workspace reference deployment, not a marketplace-ready multi-tenant OAuth product.
- Signed interactive actions are workspace-scoped and expire, but action nonces are not yet consumed durably after use. A valid action can therefore be replayed during its validity window; one-time nonce protection remains planned hardening.
- Durable cross-invocation delivery deduplication depends on Neon. If that store is unavailable, the runtime processes valid events with explicitly degraded process-local protection rather than silently dropping them, so duplicate side effects cannot be guaranteed away during the outage.
- Human review remains required for consequential operational decisions.
