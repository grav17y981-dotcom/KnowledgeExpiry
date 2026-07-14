import {
  App,
  type Authorize,
  type LogLevel,
  type Receiver,
  type RespondArguments,
  type RespondFn,
} from "@slack/bolt";
import type { AppConfig } from "./config.js";
import { SlackInteractionResponseError } from "./platform/slack-interaction-responder.js";
import { buildFreshnessCard, buildOwnerReviewCard } from "./blocks/freshness-card.js";
import {
  FRESHNESS_ACTION_IDS,
  OWNER_SELECT_ACTION_ID,
  parseFreshnessActionValue,
  questionKeyFor,
  readOwnerSelectContext,
  validateSelectedOwnerUserId,
} from "./schemas/verification-action.js";
import { validateFreshnessResult } from "./schemas/freshness-result.js";
import { evaluateFreshness } from "./services/freshness-rules.js";
import { generateSearchQueries } from "./services/query-generator.js";
import { searchPublicSlackContext } from "./services/real-time-search.js";
import {
  InMemoryVerificationStore,
  type VerificationStore,
} from "./services/verification-store.js";
import {
  applyPersistedVerification,
  createVerificationSaveInput,
  isAuthorizedForAction,
  verificationStatusForAction,
} from "./services/verification-workflow.js";

type MessageWithActionToken = {
  text?: string;
  subtype?: string;
  app_id?: string;
  bot_id?: string;
  bot_profile?: unknown;
  action_token?: string;
  user?: string;
  ts?: string;
  thread_ts?: string;
  channel?: string;
};

type SlackEnvelope = {
  event_id?: string;
  team_id?: string;
  team?: { id?: string };
  user?: { id?: string };
  channel?: { id?: string };
  message?: { blocks?: unknown };
  response_url?: string;
};

type ButtonAction = {
  action_id?: string;
  value?: string;
};

type OwnerSelectAction = {
  action_id?: string;
  block_id?: string;
  selected_user?: string;
};

export type KnowledgeExpiryDependencies = {
  verificationStore?: VerificationStore;
  authorize?: Authorize<boolean>;
  /** Queue/serverless runtimes can inject a receiver that does not open a server. */
  receiver?: Receiver;
  /** The transport has already claimed every delivery in a durable idempotency store. */
  externallyDeduplicated?: boolean;
  /** Serverless seam for a bounded, abortable response_url request. */
  interactionResponder?: (
    responseUrl: string,
    response: string | RespondArguments,
  ) => Promise<void>;
  /** Test seam for routing Slack Web API calls to a local mock server. */
  slackApiUrl?: string;
};

const ACTION_STATUS_LABELS = {
  verified_current: "Verified current",
  superseded: "Superseded",
  obsolete: "Obsolete",
  needs_review: "Needs review",
} as const;

function workspaceIdFrom(body: SlackEnvelope): string | undefined {
  return body.team?.id ?? body.team_id;
}

function safeFailureCategory(error: unknown): string {
  if (error instanceof Error && /all .*Slack.*search/iu.test(error.message)) {
    return "slack_search_unavailable";
  }
  if (error instanceof Error && /evidence|validation|invalid|unknown/iu.test(error.message)) {
    return "validation_failed";
  }
  return "unexpected_failure";
}

export function createKnowledgeExpiryApp(
  config: AppConfig,
  dependencies: KnowledgeExpiryDependencies = {},
): App {
  const socketMode = dependencies.receiver ? false : Boolean(config.SLACK_APP_TOKEN);
  const verificationStore = dependencies.verificationStore ?? new InMemoryVerificationStore();
  const processedEvents = new Map<string, number>();
  const sendInteractionResponse = async (
    envelope: SlackEnvelope,
    respond: RespondFn,
    response: string | RespondArguments,
  ): Promise<void> => {
    try {
      if (dependencies.interactionResponder && envelope.response_url) {
        await dependencies.interactionResponder(envelope.response_url, response);
        return;
      }
      await respond(response);
    } catch (error) {
      if (error instanceof SlackInteractionResponseError) throw error;
      throw new SlackInteractionResponseError("Slack interaction response failed");
    }
  };
  const app = new App({
    ...(dependencies.authorize
      ? { authorize: dependencies.authorize }
      : { token: config.SLACK_BOT_TOKEN }),
    signingSecret: config.SLACK_SIGNING_SECRET,
    socketMode,
    appToken: dependencies.receiver ? undefined : config.SLACK_APP_TOKEN,
    receiver: dependencies.receiver,
    logLevel: config.LOG_LEVEL as LogLevel,
    clientOptions: {
      ...(dependencies.slackApiUrl ? { slackApiUrl: dependencies.slackApiUrl } : {}),
      // Do not automatically replay non-idempotent message writes after an
      // ambiguous network failure. Search already has two bounded independent
      // queries and safely retains partial evidence.
      timeout: 10_000,
      retryConfig: { retries: 0 },
      attachOriginalToWebAPIRequestError: false,
      rejectRateLimitedCalls: true,
    },
    customRoutes: [{
      path: "/health",
      method: ["GET", "HEAD"],
      handler: (_request, response) => {
        response.writeHead(200, {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store",
        });
        response.end('{"status":"ok"}');
      },
    }],
  });

  app.message(async ({ message, body, client, say, logger, context }) => {
    const incoming = message as MessageWithActionToken;
    if (
      incoming.subtype
      || incoming.app_id
      || incoming.bot_id
      || incoming.bot_profile
      || incoming.user === context.botUserId
      || !incoming.text?.trim()
      || !incoming.user
    ) return;

    const envelope = body as SlackEnvelope;
    const workspaceId = workspaceIdFrom(envelope);
    if (!workspaceId) {
      await say("I could not identify this Slack workspace safely. Please retry from the KnowledgeExpiry Messages tab.");
      return;
    }

    const deduplicationKey = envelope.event_id
      ?? `${workspaceId}:${incoming.channel ?? "dm"}:${incoming.ts ?? "unknown"}`;
    if (!dependencies.externallyDeduplicated) {
      const now = Date.now();
      for (const [key, seenAt] of processedEvents) {
        if (now - seenAt > 5 * 60_000) processedEvents.delete(key);
      }
      if (processedEvents.has(deduplicationKey)) return;
      processedEvents.set(deduplicationKey, now);
    }

    const actionToken = incoming.action_token;
    if (!actionToken) {
      // Slack's Real-time Search action token is attached to an eligible
      // user-triggered event. A reply here could itself be delivered as a
      // message.im event and create a self-reply loop, so fail closed without
      // producing another Slack message.
      logger.warn("KnowledgeExpiry ignored message: slack_action_token_missing");
      return;
    }

    const threadTs = incoming.thread_ts ?? incoming.ts;
    const updateProgress = async (
      status: string,
      loadingMessages?: string[],
    ): Promise<void> => {
      if (!incoming.channel || !threadTs) return;
      try {
        await client.assistant.threads.setStatus({
          channel_id: incoming.channel,
          thread_ts: threadTs,
          status,
          ...(loadingMessages ? { loading_messages: loadingMessages } : {}),
        });
      } catch {
        // Progress is optional UX; never let it block the source-backed answer.
        logger.error("KnowledgeExpiry progress update failed: slack_status_unavailable");
      }
    };
    await updateProgress("is checking knowledge freshness...", [
      "Searching relevant Slack messages...",
      "Comparing older and newer guidance...",
      "Preparing a source-backed result...",
    ]);

    try {
      const question = incoming.text.trim();
      const questionKey = questionKeyFor(question);
      const verificationLookup = verificationStore.findLatest({ workspaceId, questionKey });
      const queries = generateSearchQueries(question);
      const evidence = await searchPublicSlackContext(client, queries, actionToken);
      const evaluated = validateFreshnessResult(evaluateFreshness(question, evidence), evidence);
      const storedVerification = await verificationLookup;

      let result = evaluated;
      let displayedEvidence = evidence;
      let verification: { verifierUserId: string; verifiedAt: string } | undefined;
      let persistenceNotice: string | undefined;

      if (storedVerification.outcome === "found") {
        const applied = applyPersistedVerification(evaluated, evidence, storedVerification.record);
        result = validateFreshnessResult(applied.result, applied.evidence);
        displayedEvidence = applied.evidence;
        verification = applied.verification;
        if (applied.notice) persistenceNotice = applied.notice;
      } else if (storedVerification.outcome === "unavailable") {
        persistenceNotice = "Stored verification could not be checked; this answer is based on live Slack evidence only.";
      }

      try {
        await say({
          text: `${result.status}: ${result.reason}`,
          ...(threadTs ? { thread_ts: threadTs } : {}),
          blocks: buildFreshnessCard(result, displayedEvidence, {
            interactionMode: verificationStore.available ? "result" : "none",
            ...(verificationStore.available ? {
              actionContext: {
                workspaceId,
                questionKey,
                requesterUserId: incoming.user,
                signingSecret: config.SLACK_SIGNING_SECRET,
              },
            } : {}),
            verification,
            notice: persistenceNotice,
          }),
        });
      } catch {
        // An accepted Slack write can still lose its response connection. Do
        // not send a second message or retry the delivery after that ambiguity.
        logger.error("KnowledgeExpiry result delivery failed: slack_write_unconfirmed");
        await updateProgress("");
      }
    } catch (error) {
      logger.error(`KnowledgeExpiry search failed: ${safeFailureCategory(error)}`);
      try {
        await say({
          text: "I could not complete this freshness check safely. Please retry in a moment.",
          ...(threadTs ? { thread_ts: threadTs } : {}),
        });
      } catch {
        logger.error("KnowledgeExpiry failure notice delivery failed: slack_write_unconfirmed");
        await updateProgress("");
      }
    }
  });

  app.action(OWNER_SELECT_ACTION_ID, async ({ ack, action, body, client, respond, logger }) => {
    await ack();
    const selection = action as OwnerSelectAction;
    const envelope = body as SlackEnvelope;
    const workspaceId = workspaceIdFrom(envelope);
    const actorUserId = envelope.user?.id;

    try {
      if (!workspaceId || !actorUserId) throw new Error("Invalid owner-selection envelope");
      const context = readOwnerSelectContext(selection.block_id, {
        signingSecret: config.SLACK_SIGNING_SECRET,
        workspaceId,
      });
      const selectedOwnerUserId = validateSelectedOwnerUserId(selection.selected_user);
      if (context.requesterUserId !== actorUserId) {
        await sendInteractionResponse(envelope, respond, { text: "Only the requester can choose an owner for this review.", replace_original: false });
        return;
      }
      if (!verificationStore.available) {
        await sendInteractionResponse(envelope, respond, { text: "Verification storage is temporarily unavailable. No owner request was sent.", replace_original: false });
        return;
      }

      await client.chat.postMessage({
        channel: selectedOwnerUserId,
        text: "Please verify this KnowledgeExpiry result.",
        blocks: buildOwnerReviewCard(envelope.message?.blocks, {
          workspaceId,
          questionKey: context.questionKey,
          requesterUserId: context.requesterUserId,
          ownerUserId: selectedOwnerUserId,
          signingSecret: config.SLACK_SIGNING_SECRET,
        }),
      });
      await sendInteractionResponse(envelope, respond, { text: `Confirmation requested from <@${selectedOwnerUserId}>.`, replace_original: false });
    } catch (error) {
      logger.error(`KnowledgeExpiry owner selection failed: ${safeFailureCategory(error)}`);
      if (error instanceof SlackInteractionResponseError) throw error;
      await sendInteractionResponse(envelope, respond, { text: "I could not request that owner safely. No verification decision was saved.", replace_original: false });
    }
  });

  for (const actionId of Object.values(FRESHNESS_ACTION_IDS)) {
    app.action(actionId, async ({ ack, action, body, client, respond, logger }) => {
      await ack();
      const button = action as ButtonAction;
      const envelope = body as SlackEnvelope;
      const workspaceId = workspaceIdFrom(envelope);
      const actorUserId = envelope.user?.id;

      try {
        if (!workspaceId || !actorUserId || !button.action_id || !button.value) {
          throw new Error("Invalid Slack action envelope");
        }

        const parsed = parseFreshnessActionValue(button.action_id, button.value, {
          signingSecret: config.SLACK_SIGNING_SECRET,
          workspaceId,
        });
        if (!isAuthorizedForAction(actorUserId, parsed.action, parsed)) {
          await sendInteractionResponse(envelope, respond, { text: "You are not authorized to apply this verification action.", replace_original: false });
          return;
        }

        if (parsed.action === "dismiss") {
          await sendInteractionResponse(envelope, respond, { text: "Dismissed. No verification decision was saved.", replace_original: false });
          return;
        }

        if (parsed.action === "request_confirmation") {
          const ownerUserId = parsed.ownerUserId;
          if (!ownerUserId) throw new Error("No trusted owner is available");
          if (!verificationStore.available) {
            await sendInteractionResponse(envelope, respond, { text: "Verification storage is temporarily unavailable. No owner request was sent.", replace_original: false });
            return;
          }
          await client.chat.postMessage({
            channel: ownerUserId,
            text: "Please verify this KnowledgeExpiry result.",
            blocks: buildOwnerReviewCard(envelope.message?.blocks, {
              workspaceId,
              questionKey: parsed.questionKey,
              requesterUserId: parsed.requesterUserId,
              ownerUserId,
              signingSecret: config.SLACK_SIGNING_SECRET,
            }),
          });
          await sendInteractionResponse(envelope, respond, { text: `Confirmation requested from <@${ownerUserId}>.`, replace_original: false });
          return;
        }

        if (parsed.action === "not_owner") {
          await sendInteractionResponse(envelope, respond, {
            text: "Thanks. No verification decision was saved. Ask the requester to choose another owner from the original result.",
            replace_original: false,
          });
          return;
        }

        const status = verificationStatusForAction(parsed.action);
        if (!status) throw new Error("Unsupported verification action");
        const saved = await verificationStore.save(createVerificationSaveInput(parsed, status, actorUserId));
        if (saved.outcome === "unavailable") {
          await sendInteractionResponse(envelope, respond, { text: "Verification storage is temporarily unavailable. No decision was saved.", replace_original: false });
          return;
        }

        await sendInteractionResponse(envelope, respond, {
          text: `${ACTION_STATUS_LABELS[status]} recorded by <@${actorUserId}>. Future matching questions will show this verification and date.`,
          replace_original: false,
        });
      } catch (error) {
        logger.error(`KnowledgeExpiry action failed: ${safeFailureCategory(error)}`);
        if (error instanceof SlackInteractionResponseError) throw error;
        await sendInteractionResponse(envelope, respond, { text: "I could not apply that action safely. No verification decision was saved.", replace_original: false });
      }
    });
  }

  return app;
}
