# Security Policy

## Supported version

Security fixes are applied to the latest commit on `main`. This project is an early-stage reference implementation and does not currently maintain multiple supported release lines.

## Report a vulnerability privately

Please do **not** open a public issue for a vulnerability, exposed credential, private workspace identifier, or report containing real Slack data.

Use GitHub's private vulnerability reporting flow from the repository's **Security** tab and include:

- the affected file, route, or workflow;
- clear reproduction steps or a minimal synthetic proof of concept;
- the expected security boundary and observed behavior;
- likely impact and any suggested mitigation.

If private reporting is unavailable, open a minimal issue titled `Security contact request` without technical details or sensitive data. A maintainer can then establish a private channel.

## Scope priorities

Reports are especially helpful when they concern:

- Slack request-signature or internal-envelope bypasses;
- forged, replayed, or cross-workspace verification actions;
- unauthorized Slack search or message disclosure;
- storage or logging of Real-Time Search results;
- token, database credential, or environment-variable exposure;
- SQL injection, unsafe redirects, or server-side request forgery;
- duplicate external side effects after Slack retries;
- vulnerable production dependencies with a reachable attack path.

## Safe handling

Use synthetic identifiers and content in every report. Do not test against a workspace, user, or deployment you do not own or have explicit permission to assess. Do not retain or share any data returned by Slack Real-Time Search.

We will acknowledge a complete report as soon as practical, validate it against the current code, and coordinate remediation and disclosure before publishing details.
