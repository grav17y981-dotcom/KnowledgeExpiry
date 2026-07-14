# Contributing to KnowledgeExpiry

Thanks for helping make workplace knowledge safer to use. Bug reports, focused feature proposals, documentation improvements, and well-tested pull requests are welcome.

## Before you start

- Search existing issues and pull requests to avoid duplicate work.
- Open an issue before a large behavior, architecture, persistence, or Slack-scope change.
- Use only fictional Slack content in code, tests, screenshots, and demos.
- Never include tokens, connection strings, workspace URLs, message permalinks, real user IDs, or customer data.
- Report vulnerabilities privately using [SECURITY.md](SECURITY.md).

## Local setup

You need Node.js 24 or newer.

```bash
git clone https://github.com/grav17y981-dotcom/KnowledgeExpiry.git
cd KnowledgeExpiry
npm ci
npm test
```

For a local Slack sandbox, copy `.env.example` to `.env` and add your own development credentials. `.env` is ignored and must remain untracked.

## Making a change

1. Create a focused branch from `main`.
2. Keep the diff scoped to one problem or feature.
3. Add or update tests for behavior changes.
4. Preserve the project's safety invariants:
   - age alone does not make guidance stale;
   - every cited source comes from the current retrieval result;
   - insufficient evidence never becomes invented guidance;
   - Slack Real-Time Search results are processed transiently and never persisted;
   - actions remain workspace-scoped and authenticated;
   - failures never pretend that a verification was saved.
5. Run the full checks:

   ```bash
   npm run check
   npm test
   npm audit --omit=dev --audit-level=high
   ```

6. Open a pull request using the template and explain the user impact and validation performed.

## Style

- Prefer small, explicit TypeScript functions over clever abstractions.
- Validate data at external boundaries.
- Keep logs categorical and free of Slack payloads or provider error objects.
- Match the existing import style and repository naming conventions.
- Update public documentation when behavior or configuration changes.

## Documentation-only changes

Documentation fixes are valuable. Please verify local links, keep setup steps cross-platform where practical, and distinguish implemented behavior from future ideas.
