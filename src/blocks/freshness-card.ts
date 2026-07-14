import type { Button, KnownBlock, UsersSelect } from "@slack/types";
import { randomBytes } from "node:crypto";
import {
  FRESHNESS_ACTION_IDS,
  OWNER_SELECT_ACTION_ID,
  assertKnownEvidenceIds,
  encodeFreshnessActionValue,
  ownerSelectBlockId,
  questionKeyFor,
  type FreshnessAction,
} from "../schemas/verification-action.js";
import type { FreshnessResult, FreshnessStatus, SlackEvidence } from "../types.js";

export const STATUS_PRESENTATION: Record<FreshnessStatus, { label: string; emoji: string }> = {
  verified_current: { label: "Verified current", emoji: ":large_green_circle:" },
  likely_current: { label: "Likely current", emoji: ":large_green_circle:" },
  needs_review: { label: "Needs review", emoji: ":large_yellow_circle:" },
  likely_outdated: { label: "Likely outdated", emoji: ":large_orange_circle:" },
  superseded: { label: "Superseded", emoji: ":red_circle:" },
  obsolete: { label: "Obsolete", emoji: ":red_circle:" },
  insufficient_evidence: { label: "Insufficient evidence", emoji: ":white_circle:" },
};

export const EVIDENCE_STRENGTH_PRESENTATION: Record<FreshnessStatus, string> = {
  verified_current: "Human verification recorded",
  likely_current: "Supporting confirmation found",
  needs_review: "Incomplete or conflicting evidence",
  likely_outdated: "Strong change signal",
  superseded: "Strong replacement signal",
  obsolete: "Human-marked obsolete",
  insufficient_evidence: "Insufficient evidence",
};

export type FreshnessCardVerification = {
  verifierUserId: string;
  verifiedAt: string;
};

export type FreshnessCardActionContext = {
  workspaceId: string;
  questionKey: string;
  requesterUserId: string;
  signingSecret: string;
  nonce?: string;
  issuedAt?: number;
};

export type FreshnessCardOptions = {
  interactionMode?: "result" | "none";
  actionContext?: FreshnessCardActionContext;
  verification?: FreshnessCardVerification;
  notice?: string;
};

export type OwnerReviewCardOptions = FreshnessCardActionContext & {
  questionKey: string;
  ownerUserId: string;
};

const SLACK_ID_PATTERN = /^[A-Z][A-Z0-9-]+$/;

function escapeMrkdwn(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function cleanSourceText(value: string): string {
  return escapeMrkdwn(value.replace(/\s+/g, " ").replace(/\|/g, "/").trim().slice(0, 120));
}

function safePermalink(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}

function slackTimestamp(value: string): string {
  const seconds = Math.floor(Number(value));
  if (!Number.isSafeInteger(seconds) || seconds <= 0) return escapeMrkdwn(value);
  const fallback = new Date(seconds * 1_000).toISOString();
  return `<!date^${seconds}^{date_short_pretty} at {time}|${fallback}>`;
}

function sourceLocation(evidence: SlackEvidence): string {
  const channel = SLACK_ID_PATTERN.test(evidence.channelId)
    ? `<#${evidence.channelId}>`
    : escapeMrkdwn(evidence.channelId);
  return `${channel} - ${slackTimestamp(evidence.messageTs)}`;
}

function sourceLine(evidence: SlackEvidence, role: string): string {
  const sourceText = cleanSourceText(evidence.text) || "Slack source reference";
  const description = `${escapeMrkdwn(role)}: ${sourceText}`;
  const permalink = safePermalink(evidence.permalink);
  return permalink
    ? `<${permalink}|${description}>`
    : `${description}\n_${sourceLocation(evidence)}_`;
}

function suggestedOwner(result: FreshnessResult): string | undefined {
  if (result.suggestedOwnerUserId && SLACK_ID_PATTERN.test(result.suggestedOwnerUserId)) {
    return `<@${result.suggestedOwnerUserId}>`;
  }
  return result.suggestedOwnerName?.trim()
    ? escapeMrkdwn(result.suggestedOwnerName.trim())
    : undefined;
}

function assertSuggestedOwnerIsEvidenceBacked(
  result: FreshnessResult,
  evidence: SlackEvidence[],
): void {
  const ownerUserId = result.suggestedOwnerUserId;
  if (!ownerUserId) return;
  const citedIds = new Set(result.evidence.map(({ sourceId }) => sourceId));
  const supported = evidence.some((item) => (
    citedIds.has(item.id)
    && (item.authorUserId === ownerUserId || item.text.includes(`<@${ownerUserId}>`))
  ));
  if (!supported) throw new Error("Suggested owner is not backed by cited Slack evidence");
}

function verificationLine(verification: FreshnessCardVerification): string | undefined {
  if (!SLACK_ID_PATTERN.test(verification.verifierUserId)) return undefined;
  const verifiedAt = Date.parse(verification.verifiedAt);
  if (!Number.isFinite(verifiedAt)) return undefined;
  const seconds = Math.floor(verifiedAt / 1_000);
  const fallback = new Date(verifiedAt).toISOString();
  return `Verified by <@${verification.verifierUserId}> on <!date^${seconds}^{date_long_pretty}|${fallback}>`;
}

function actionButton(
  action: FreshnessAction,
  label: string,
  context: FreshnessCardActionContext & { questionKey: string; ownerUserId?: string },
  style?: Button["style"],
): Button {
  const value = encodeFreshnessActionValue(action, {
    workspaceId: context.workspaceId,
    questionKey: context.questionKey,
    requesterUserId: context.requesterUserId,
    ...(context.ownerUserId ? { ownerUserId: context.ownerUserId } : {}),
    ...(context.nonce ? { nonce: context.nonce } : {}),
    ...(context.issuedAt !== undefined ? { issuedAt: context.issuedAt } : {}),
  }, context.signingSecret);

  return {
    type: "button",
    action_id: FRESHNESS_ACTION_IDS[action],
    text: { type: "plain_text", text: label },
    accessibility_label: label,
    value,
    ...(style ? { style } : {}),
  };
}

function resultActions(
  result: FreshnessResult,
  hasEvidence: boolean,
  actionContext: FreshnessCardActionContext,
): Array<Button | UsersSelect> {
  const ownerUserId = result.suggestedOwnerUserId
    && SLACK_ID_PATTERN.test(result.suggestedOwnerUserId)
    ? result.suggestedOwnerUserId
    : undefined;
  const context = {
    ...actionContext,
    ...(ownerUserId ? { ownerUserId } : {}),
  };
  if (!hasEvidence) return [actionButton("dismiss", "Dismiss", context)];

  const elements: Array<Button | UsersSelect> = [];
  if (ownerUserId) {
    elements.push(actionButton("request_confirmation", "Request confirmation", context, "primary"));
  } else {
    elements.push({
      type: "users_select",
      action_id: OWNER_SELECT_ACTION_ID,
      placeholder: { type: "plain_text", text: "Choose an owner" },
    });
    elements.push(actionButton("mark_needs_review", "Needs review", context));
  }
  elements.push(
    actionButton("mark_still_current", "Still current", context),
    actionButton("mark_superseded", "Mark superseded", context),
    actionButton("mark_obsolete", "Mark obsolete", context, "danger"),
    actionButton("dismiss", "Dismiss", context),
  );
  return elements;
}

function ownerReviewActions(options: OwnerReviewCardOptions): Button[] {
  const context = {
    ...options,
    ownerUserId: options.ownerUserId,
  };
  return [
    actionButton("mark_still_current", "Still current", context, "primary"),
    actionButton("mark_superseded", "Mark superseded", context),
    actionButton("mark_obsolete", "Mark obsolete", context, "danger"),
    actionButton("mark_needs_review", "Needs review", context),
    actionButton("not_owner", "Not the owner", context),
  ];
}

export function buildFreshnessCard(
  result: FreshnessResult,
  evidence: SlackEvidence[],
  options: FreshnessCardOptions = {},
): KnownBlock[] {
  const evidenceIds = result.evidence.map(({ sourceId }) => sourceId);
  assertKnownEvidenceIds(evidenceIds, evidence);
  assertSuggestedOwnerIsEvidenceBacked(result, evidence);

  const byId = new Map(evidence.map((item) => [item.id, item]));
  const sources = result.evidence.map((reference) => sourceLine(byId.get(reference.sourceId)!, reference.role));
  const presentation = STATUS_PRESENTATION[result.status];
  const owner = suggestedOwner(result);
  const verified = options.verification ? verificationLine(options.verification) : undefined;

  const blocks: KnownBlock[] = [
    {
      type: "header",
      text: { type: "plain_text", text: "Knowledge freshness check" },
    },
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*${presentation.emoji} ${presentation.label}*\n*Question:* ${escapeMrkdwn(result.topic)}\n*Why:* ${escapeMrkdwn(result.reason)}`,
      },
    },
  ];

  if (result.originalGuidance || result.currentGuidance) {
    blocks.push({
      type: "section",
      fields: [
        { type: "mrkdwn", text: `*Original guidance*\n${escapeMrkdwn(result.originalGuidance ?? "Not identified")}` },
        { type: "mrkdwn", text: `*Newer guidance*\n${escapeMrkdwn(result.currentGuidance ?? "No confirmed replacement found")}` },
      ],
    });
  }

  blocks.push({
    type: "context",
    elements: [{
      type: "mrkdwn",
      text: `Evidence-strength signal: ${EVIDENCE_STRENGTH_PRESENTATION[result.status]} _(heuristic, not a probability)_`,
    }],
  });

  if (sources.length > 0) {
    blocks.push({
      type: "section",
      text: { type: "mrkdwn", text: `*Sources*\n${sources.join("\n")}` },
    });
  }

  if (owner || verified) {
    const metadata = [
      owner ? `*Suggested owner*\n${owner}` : undefined,
      verified ? `*Verification*\n${verified}` : undefined,
    ].filter((value): value is string => Boolean(value));
    blocks.push({
      type: "section",
      fields: metadata.map((text) => ({ type: "mrkdwn", text })),
    });
  }

  if (options.notice?.trim()) {
    blocks.push({
      type: "context",
      elements: [{ type: "mrkdwn", text: escapeMrkdwn(options.notice.trim()) }],
    });
  }

  const interactionMode = options.interactionMode
    ?? (options.actionContext ? "result" : "none");
  if (interactionMode === "result") {
    if (!options.actionContext) throw new Error("Interactive cards require signed action context");
    if (options.actionContext.questionKey !== questionKeyFor(result.topic)) {
      throw new Error("Signed action question key does not match the displayed question");
    }
    const elements = resultActions(result, evidenceIds.length > 0, options.actionContext);
    const hasOwnerSelect = elements.some((element) => element.type === "users_select");
    blocks.push({
      type: "actions",
      block_id: hasOwnerSelect
        ? ownerSelectBlockId({
          workspaceId: options.actionContext.workspaceId,
          questionKey: options.actionContext.questionKey,
          requesterUserId: options.actionContext.requesterUserId,
          ...(options.actionContext.nonce ? { nonce: options.actionContext.nonce } : {}),
          ...(options.actionContext.issuedAt !== undefined
            ? { issuedAt: options.actionContext.issuedAt }
            : {}),
        }, options.actionContext.signingSecret)
        : "knowledge_expiry_result_actions",
      elements,
    });
  }

  return blocks;
}

function transientReviewBlocks(value: unknown): KnownBlock[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 50) {
    throw new Error("Owner review requires source result blocks");
  }
  const allowed: Record<string, unknown>[] = [];
  for (const block of value) {
    if (!block || typeof block !== "object" || Array.isArray(block)) {
      throw new Error("Owner review source blocks are malformed");
    }
    const candidate = block as Record<string, unknown>;
    const type = String(candidate.type);
    if (type === "header" || type === "actions") continue;
    if (!["section", "context", "divider"].includes(type)) {
      throw new Error("Owner review source blocks contain an unsupported block");
    }
    if (type === "section" && candidate.accessory !== undefined) {
      throw new Error("Owner review source blocks contain an interactive accessory");
    }
    allowed.push(candidate);
  }
  if (allowed.length === 0 || allowed.length > 45) {
    throw new Error("Owner review requires bounded source result blocks");
  }
  const serialized = JSON.stringify(allowed);
  if (serialized.length > 40_000) throw new Error("Owner review source blocks are too large");
  return JSON.parse(serialized) as KnownBlock[];
}

/**
 * Forwards the app's existing result blocks inside Slack and replaces all
 * interactive controls with owner-bound signed actions. Nothing is persisted.
 */
export function buildOwnerReviewCard(
  sourceResultBlocks: unknown,
  options: OwnerReviewCardOptions,
): KnownBlock[] {
  const blocks = transientReviewBlocks(sourceResultBlocks);
  return [
    {
      type: "header",
      text: { type: "plain_text", text: "Knowledge verification request" },
    },
    ...blocks,
    {
      type: "context",
      elements: [{ type: "mrkdwn", text: `Requested by <@${options.requesterUserId}>` }],
    },
    {
      type: "actions",
      block_id: `knowledge_expiry_owner_review_actions:${randomBytes(8).toString("hex")}`,
      elements: ownerReviewActions(options),
    },
  ];
}
