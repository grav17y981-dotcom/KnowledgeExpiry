import { createHmac, randomBytes } from "node:crypto";
import { neon } from "@neondatabase/serverless";

const CLAIM_TABLE = "knowledge_expiry_slack_event_claims";
const MAX_COMPLETION_POLLS = 30;

function fail(category) {
  console.error(`Live duplicate-delivery proof failed: ${category}`);
  process.exitCode = 1;
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function normalizedTimestamp(value) {
  const date = value instanceof Date ? value : new Date(String(value));
  const milliseconds = date.valueOf();
  if (!Number.isFinite(milliseconds)) throw new Error("invalid_claim_timestamp");
  return date.toISOString();
}

async function main() {
  if (process.env.LIVE_DEDUP_PROOF !== "yes") {
    throw new Error("explicit_opt_in_required");
  }

  const [rawBaseUrl, workspaceId] = process.argv.slice(2);
  const signingSecret = process.env.SLACK_SIGNING_SECRET;
  const databaseUrl = process.env.DATABASE_URL;
  if (!rawBaseUrl || !workspaceId) throw new Error("arguments_missing");
  if (!signingSecret) throw new Error("slack_signing_secret_missing");

  const baseUrl = new URL(rawBaseUrl);
  if (
    baseUrl.protocol !== "https:"
    || baseUrl.username
    || baseUrl.password
    || baseUrl.pathname !== "/"
    || baseUrl.search
    || baseUrl.hash
  ) {
    throw new Error("unexpected_deployment_origin");
  }
  if (!/^T[A-Z0-9]{8,}$/u.test(workspaceId)) {
    throw new Error("invalid_workspace_id");
  }

  const eventId = `EvLIVE${randomBytes(12).toString("hex")}`;
  const eventTimestamp = `${Math.floor(Date.now() / 1_000)}.000000`;
  const rawBody = JSON.stringify({
    type: "event_callback",
    team_id: workspaceId,
    api_app_id: "A0LIVEPROOF",
    event_id: eventId,
    event_time: Math.floor(Date.now() / 1_000),
    event: {
      type: "message",
      user: "U0LIVEPROOF",
      channel: "D0LIVEPROOF",
      channel_type: "im",
      text: "synthetic duplicate-delivery proof",
      ts: eventTimestamp,
    },
  });
  const requestTimestamp = Math.floor(Date.now() / 1_000).toString();
  const signature = `v0=${createHmac("sha256", signingSecret)
    .update(`v0:${requestTimestamp}:${rawBody}`, "utf8")
    .digest("hex")}`;
  const ingressUrl = new URL("/slack/events", baseUrl);

  async function deliver(isRetry) {
    const response = await fetch(ingressUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json; charset=utf-8",
        "x-slack-request-timestamp": requestTimestamp,
        "x-slack-signature": signature,
        ...(isRetry
          ? {
              "x-slack-retry-num": "1",
              "x-slack-retry-reason": "http_timeout",
            }
          : {}),
      },
      body: rawBody,
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
    });
    if (response.status !== 200) throw new Error("ingress_rejected");
    return response.status;
  }

  const firstIngressStatus = await deliver(false);

  if (!databaseUrl) {
    // Netlify owns the production DATABASE_URL. When it is intentionally not
    // copied into local development, submit the real retry but leave the
    // metadata-only claim verification to the signed-in Neon SQL console.
    await delay(15_000);
    const retryIngressStatus = await deliver(true);
    await delay(10_000);
    console.log(JSON.stringify({
      proofEventId: eventId,
      firstIngressStatus,
      retryIngressStatus,
      neonClaimVerification: "manual_required",
      slackMessageExpected: false,
    }));
    return;
  }

  const sql = neon(databaseUrl);
  async function readClaim() {
    const rows = await sql.query(
      `SELECT status, updated_at FROM ${CLAIM_TABLE}
       WHERE workspace_id = $1 AND delivery_id = $2`,
      [workspaceId, `event:${eventId}`],
      { fetchOptions: { signal: AbortSignal.timeout(15_000) } },
    );
    return rows[0];
  }

  async function waitForCompletedClaim() {
    for (let attempt = 0; attempt < MAX_COMPLETION_POLLS; attempt += 1) {
      const claim = await readClaim();
      if (claim?.status === "completed") return claim;
      await delay(1_000);
    }
    throw new Error("claim_not_completed");
  }

  const firstClaim = await waitForCompletedClaim();
  const firstUpdatedAt = normalizedTimestamp(firstClaim.updated_at);

  const retryIngressStatus = await deliver(true);
  await delay(5_000);
  const retryClaim = await readClaim();
  if (retryClaim?.status !== "completed") throw new Error("retry_claim_not_completed");
  const retryUpdatedAt = normalizedTimestamp(retryClaim.updated_at);
  if (retryUpdatedAt !== firstUpdatedAt) throw new Error("completed_claim_was_mutated");

  console.log(JSON.stringify({
    firstIngressStatus,
    firstClaimStatus: firstClaim.status,
    retryIngressStatus,
    retryClaimStatus: retryClaim.status,
    completedClaimTimestampUnchanged: true,
    slackMessageExpected: false,
  }));
}

main().catch((error) => {
  const category = error instanceof Error && /^[a-z_]+$/u.test(error.message)
    ? error.message
    : "unexpected_failure";
  fail(category);
});
