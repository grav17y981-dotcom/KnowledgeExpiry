# Deployment Guide

KnowledgeExpiry supports local Socket Mode and hosted signed HTTP delivery. Use a Slack developer sandbox and synthetic messages while evaluating the project.

## Before deploying

- Node.js 24 or newer
- A Slack app created from [`manifest.json`](../manifest.json)
- A Netlify project connected to this repository
- A Neon Postgres project for durable verification decisions and delivery leases

Provider plans and limits change. Review the current Slack, Netlify, and Neon documentation before relying on any free tier or production limit.

## 1. Prepare the database

Apply the SQL files in [`db/migrations`](../db/migrations/) in numeric order. The zero-copy migration removes legacy review contexts and any older columns that could contain Slack Real-Time Search output.

Use a pooled Neon connection string and keep it only in your hosting provider's encrypted environment-variable settings.

The runtime ignores verification decisions older than 90 days and removes expired rows whenever the store initializes, reads, or writes. If your policy requires physical deletion on schedule even when the app is idle, run this statement daily with your database scheduler:

```sql
DELETE FROM knowledge_expiry_verifications
WHERE verified_at <= NOW() - INTERVAL '90 days';
```

## 2. Configure Netlify

Import the repository. [`netlify.toml`](../netlify.toml) already defines the build command, static publish directory, Functions directory, and Node runtime.

Add these environment variables in the Netlify UI:

| Variable | Purpose |
|---|---|
| `SLACK_BOT_TOKEN` | Slack Web API access |
| `SLACK_SIGNING_SECRET` | Incoming Slack request verification and authenticated action context |
| `DATABASE_URL` | Neon persistence |
| `NETLIFY_BACKGROUND_SECRET` | Internal Edge-to-Background authentication; use at least 32 random characters |

Leave `SLACK_APP_TOKEN` unset in hosted HTTP mode. Do not commit values to `.env`, `netlify.toml`, generated manifests, screenshots, or logs.

Deploy once and confirm:

```text
GET https://YOUR-PROJECT.netlify.app/health
{"status":"ok"}
```

## 3. Generate the hosted Slack manifest

Set the generated HTTPS origin locally, then run:

```bash
APP_BASE_URL=https://YOUR-PROJECT.netlify.app npm run manifest:http
```

PowerShell:

```powershell
$env:APP_BASE_URL='https://YOUR-PROJECT.netlify.app'
npm run manifest:http
Remove-Item Env:APP_BASE_URL
```

This creates the ignored `manifest.http.generated.json` with Socket Mode disabled and both Slack request URLs pointed at `/slack/events`. Apply it in Slack app settings. Reinstall the app only if Slack reports a scope change.

## 4. Validate the release

Follow [validation.md](validation.md) using fictional public-channel messages. At minimum, verify:

- health returns HTTP 200;
- a question produces exactly one source-backed result;
- each source opens the intended synthetic message;
- an authorized requester or selected owner can record a decision;
- the same canonicalized question performs a fresh search and displays prior verification metadata;
- newer evidence remains in control;
- duplicate events and actions do not repeat completed side effects;
- no search result, raw payload, token, or provider error appears in database rows or logs.

## Rollback

Roll back application code to a previously successful Netlify deploy. To return to local development, reapply [`manifest.json`](../manifest.json) and restore `SLACK_APP_TOKEN` only in your local `.env`.

If a credential may have been exposed, rotate it at the provider before redeploying. Reverting a commit does not remove a secret from Git history.
