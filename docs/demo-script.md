# KnowledgeExpiry Demo Script (Under Three Minutes)

Use only the fictional Heroku and Vercel messages in the Slack developer sandbox. Close or hide any screen that could reveal tokens, connection strings, environment variables, billing details, or unrelated Slack content before recording.

## 0:00-0:20 - The problem

Say:

> Teams search Slack for answers every day, but old answers do not come with expiration dates. An outdated instruction can look just as trustworthy as a current one.

Show the KnowledgeExpiry Messages tab and the `#engineering` channel.

## 0:20-0:40 - Conflicting guidance

Show these two synthetic messages:

1. `Production deployments are handled through Heroku. Run npm run deploy:prod after merging into main.`
2. `Starting today, production is deployed through Vercel. The Heroku pipeline has been retired. Please do not use the older Heroku instructions.`

## 0:40-1:10 - Ask KnowledgeExpiry

Send once:

> What is our current production deployment process?

Show the single **Superseded** result, with Heroku as the original guidance and Vercel as the replacement.

## 1:10-1:40 - Inspect the evidence

Open the original and replacement source links and show that each resolves to the correct human-authored Slack message.

Say:

> KnowledgeExpiry did not flag the message merely because it was old. It found a newer announcement that explicitly retired the previous process and cited both Slack sources.

## 1:40-2:10 - Human verification

Select **Request confirmation**. In the owner review, select **Mark superseded** once and show the confirmation.

## 2:10-2:30 - Persistent verified state

Ask the same question again. Show the saved status, human-verification metadata, evidence-strength signal, and both fresh Slack sources.

Say:

> The human decision is stored as metadata in Neon and appears on later matching questions; Slack remains the source of the message content.

## 2:30-2:50 - Architecture and data boundary

Show the README architecture diagram.

Say:

> Signed Slack requests enter through Netlify Edge, move through an authenticated background queue, use deterministic Real-Time Search and freshness rules, and persist only verification and delivery metadata in Neon. The workflow requires no external AI model or model API key.

## 2:50-2:58 - Close

Say:

> KnowledgeExpiry turns Slack from searchable history into a self-correcting knowledge system.

Stop the recording before three minutes and review the exported video once for readability, audio, secret exposure, and total duration.

## Public portfolio cut

For the public website, edit this sequence to a focused 60–90 second version: old Heroku guidance, new Vercel replacement, one question, both attributed sources, the superseded result, and human verification. The site must continue to work when no video is present.

See [Demo media replacement guide](demo-media.md) for the future media, caption, and poster paths and the checklist to follow before enabling the native video element.
