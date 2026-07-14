import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import {
  createQuestionKey,
  QuestionKeySchema,
} from "../services/verification-store.js";
import type { SlackEvidence } from "../types.js";

export const FRESHNESS_ACTIONS = [
  "request_confirmation",
  "mark_still_current",
  "mark_superseded",
  "mark_obsolete",
  "mark_needs_review",
  "not_owner",
  "dismiss",
] as const;

export type FreshnessAction = (typeof FRESHNESS_ACTIONS)[number];

export const FRESHNESS_ACTION_IDS = {
  request_confirmation: "knowledge_expiry_request_confirmation",
  mark_still_current: "knowledge_expiry_mark_still_current",
  mark_superseded: "knowledge_expiry_mark_superseded",
  mark_obsolete: "knowledge_expiry_mark_obsolete",
  mark_needs_review: "knowledge_expiry_mark_needs_review",
  not_owner: "knowledge_expiry_not_owner",
  dismiss: "knowledge_expiry_dismiss",
} as const satisfies Record<FreshnessAction, string>;

export const OWNER_SELECT_ACTION_ID = "knowledge_expiry_choose_owner";
const OWNER_SELECT_BLOCK_PREFIX = "ke-owner-v2:";
const ACTION_CONTEXT_VERSION = 2;
const ACTION_CONTEXT_TTL_SECONDS = 24 * 60 * 60;
const ACTION_CONTEXT_CLOCK_SKEW_SECONDS = 5 * 60;

export type FreshnessActionId = (typeof FRESHNESS_ACTION_IDS)[FreshnessAction];

const actionById = new Map<FreshnessActionId, FreshnessAction>(
  Object.entries(FRESHNESS_ACTION_IDS).map(([action, actionId]) => [
    actionId,
    action as FreshnessAction,
  ]),
);

const slackIdSchema = z
  .string()
  .trim()
  .min(2)
  .max(64)
  .regex(/^[A-Z][A-Z0-9-]+$/, "Invalid Slack ID");

const epochSecondsSchema = z.number().int().nonnegative().safe();
const signatureSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/u, "Invalid action signature");
const nonceSchema = z.string().regex(/^[A-Za-z0-9_-]{11}$/u, "Invalid action nonce");

const unsignedActionValueSchema = z.object({
  v: z.literal(ACTION_CONTEXT_VERSION),
  action: z.enum(FRESHNESS_ACTIONS),
  workspaceId: slackIdSchema,
  questionKey: QuestionKeySchema,
  requesterUserId: slackIdSchema,
  ownerUserId: slackIdSchema.optional(),
  nonce: nonceSchema,
  issuedAt: epochSecondsSchema,
  expiresAt: epochSecondsSchema,
}).strict();

export const freshnessActionValueSchema = unsignedActionValueSchema.extend({
  signature: signatureSchema,
}).strict();

export type FreshnessActionValue = z.infer<typeof freshnessActionValueSchema>;

export type FreshnessActionContextInput = {
  workspaceId: string;
  questionKey: string;
  requesterUserId: string;
  ownerUserId?: string;
  nonce?: string;
  issuedAt?: number;
};

export type FreshnessActionTrustContext = {
  signingSecret: string;
  workspaceId: string;
  now?: number;
};

export type OwnerSelectContext = {
  workspaceId: string;
  questionKey: string;
  requesterUserId: string;
  issuedAt: number;
  expiresAt: number;
};

function signingSecret(value: string): string {
  return z.string().min(1).parse(value);
}

function currentEpochSeconds(value = Date.now()): number {
  const milliseconds = z.number().finite().nonnegative().parse(value);
  return Math.floor(milliseconds / 1_000);
}

function hmac(secret: string, domain: string, value: string): string {
  return createHmac("sha256", signingSecret(secret))
    .update(`${domain}\n${value}`, "utf8")
    .digest("base64url");
}

function actionNonce(value?: string): string {
  return nonceSchema.parse(value ?? randomBytes(8).toString("base64url"));
}

function signaturesMatch(actual: string, expected: string): boolean {
  const actualBytes = Buffer.from(actual, "utf8");
  const expectedBytes = Buffer.from(expected, "utf8");
  return actualBytes.length === expectedBytes.length
    && timingSafeEqual(actualBytes, expectedBytes);
}

function validateTemporalWindow(issuedAt: number, expiresAt: number, now: number): void {
  if (expiresAt - issuedAt !== ACTION_CONTEXT_TTL_SECONDS) {
    throw new Error("Invalid action context lifetime");
  }
  if (issuedAt > now + ACTION_CONTEXT_CLOCK_SKEW_SECONDS) {
    throw new Error("Action context was issued in the future");
  }
  if (expiresAt < now) {
    throw new Error("Action context expired");
  }
}

/** Produces a stable one-way correlation key without retaining the question. */
export function questionKeyFor(question: string): string {
  return createQuestionKey(question);
}

export function assertKnownEvidenceIds(
  evidenceIds: readonly string[],
  retrievedEvidence: readonly Pick<SlackEvidence, "id">[],
): void {
  const availableIds = new Set(retrievedEvidence.map(({ id }) => id));
  const unknownIds = [...new Set(evidenceIds.filter((id) => !availableIds.has(id)))];
  if (unknownIds.length > 0) {
    throw new Error(`Freshness result cited unknown evidence ID(s): ${unknownIds.join(", ")}`);
  }
}

/**
 * Encodes all authorization state into a short-lived HMAC-authenticated value.
 * The payload intentionally contains no raw question or Slack search result data.
 */
export function encodeFreshnessActionValue(
  action: FreshnessAction,
  context: FreshnessActionContextInput,
  secret: string,
): string {
  const issuedAt = context.issuedAt ?? currentEpochSeconds();
  const unsigned = unsignedActionValueSchema.parse({
    v: ACTION_CONTEXT_VERSION,
    action,
    workspaceId: context.workspaceId,
    questionKey: context.questionKey,
    requesterUserId: context.requesterUserId,
    ...(context.ownerUserId ? { ownerUserId: context.ownerUserId } : {}),
    nonce: actionNonce(context.nonce),
    issuedAt,
    expiresAt: issuedAt + ACTION_CONTEXT_TTL_SECONDS,
  });

  if (
    (action === "request_confirmation" || action === "not_owner")
    && !unsigned.ownerUserId
  ) {
    throw new Error(`${action} requires an authenticated owner`);
  }

  const serializedUnsigned = JSON.stringify(unsigned);
  const value = freshnessActionValueSchema.parse({
    ...unsigned,
    signature: hmac(secret, "knowledge-expiry/action/v2", serializedUnsigned),
  });
  const encoded = JSON.stringify(value);
  if (encoded.length > 2_000) throw new Error("Freshness action payload is too large");
  return encoded;
}

export function parseFreshnessActionValue(
  actionId: unknown,
  encodedValue: unknown,
  trusted: FreshnessActionTrustContext,
): FreshnessActionValue {
  if (typeof actionId !== "string" || typeof encodedValue !== "string" || encodedValue.length > 2_000) {
    throw new Error("Invalid freshness action payload");
  }
  const expectedAction = actionById.get(actionId as FreshnessActionId);
  if (!expectedAction) throw new Error("Unknown freshness action ID");

  let candidate: unknown;
  try {
    candidate = JSON.parse(encodedValue);
  } catch {
    throw new Error("Invalid freshness action JSON");
  }
  const value = freshnessActionValueSchema.parse(candidate);
  const { signature, ...unsigned } = value;
  const expectedSignature = hmac(
    trusted.signingSecret,
    "knowledge-expiry/action/v2",
    JSON.stringify(unsignedActionValueSchema.parse(unsigned)),
  );
  if (!signaturesMatch(signature, expectedSignature)) {
    throw new Error("Invalid freshness action signature");
  }
  if (value.action !== expectedAction) {
    throw new Error("Freshness action ID does not match its value");
  }
  const trustedWorkspaceId = slackIdSchema.parse(trusted.workspaceId);
  if (value.workspaceId !== trustedWorkspaceId) {
    throw new Error("Freshness action belongs to another workspace");
  }
  if (
    (value.action === "request_confirmation" || value.action === "not_owner")
    && !value.ownerUserId
  ) {
    throw new Error("Freshness action requires an authenticated owner");
  }
  validateTemporalWindow(
    value.issuedAt,
    value.expiresAt,
    currentEpochSeconds(trusted.now),
  );
  return value;
}

function compactQuestionKey(questionKey: string): string {
  const validated = QuestionKeySchema.parse(questionKey);
  return Buffer.from(validated.slice(3), "hex").toString("base64url");
}

function expandQuestionKey(value: string): string {
  if (!/^[A-Za-z0-9_-]{43}$/u.test(value)) throw new Error("Invalid compact question key");
  const bytes = Buffer.from(value, "base64url");
  if (bytes.length !== 32) throw new Error("Invalid compact question key");
  return QuestionKeySchema.parse(`q1:${bytes.toString("hex")}`);
}

function base36Epoch(value: number): string {
  return epochSecondsSchema.parse(value).toString(36);
}

function parseBase36Epoch(value: string): number {
  if (!/^[0-9a-z]+$/u.test(value)) throw new Error("Invalid owner-selection timestamp");
  return epochSecondsSchema.parse(Number.parseInt(value, 36));
}

/** Compact signed block ID that remains below Slack's 255-character limit. */
export function ownerSelectBlockId(
  context: Omit<FreshnessActionContextInput, "ownerUserId">,
  secret: string,
): string {
  const issuedAt = context.issuedAt ?? currentEpochSeconds();
  const workspaceId = slackIdSchema.parse(context.workspaceId);
  const unsigned = [
    compactQuestionKey(context.questionKey),
    slackIdSchema.parse(context.requesterUserId),
    actionNonce(context.nonce),
    base36Epoch(issuedAt),
    base36Epoch(issuedAt + ACTION_CONTEXT_TTL_SECONDS),
  ].join(".");
  const signature = hmac(
    secret,
    `knowledge-expiry/owner-select/v2/${workspaceId}`,
    unsigned,
  );
  const blockId = `${OWNER_SELECT_BLOCK_PREFIX}${unsigned}.${signature}`;
  if (blockId.length > 255) throw new Error("Owner-selection block ID is too large");
  return blockId;
}

export function readOwnerSelectContext(
  blockId: unknown,
  trusted: FreshnessActionTrustContext,
): OwnerSelectContext {
  if (typeof blockId !== "string" || !blockId.startsWith(OWNER_SELECT_BLOCK_PREFIX)) {
    throw new Error("Invalid owner-selection block ID");
  }
  const parts = blockId.slice(OWNER_SELECT_BLOCK_PREFIX.length).split(".");
  if (parts.length !== 6 || parts.some((part) => part.length === 0)) {
    throw new Error("Invalid owner-selection block ID");
  }
  const [compactKey, requesterCandidate, nonce, issuedAtText, expiresAtText, signature] = parts;
  const workspaceId = slackIdSchema.parse(trusted.workspaceId);
  const unsigned = [compactKey, requesterCandidate, nonce, issuedAtText, expiresAtText].join(".");
  const expectedSignature = hmac(
    trusted.signingSecret,
    `knowledge-expiry/owner-select/v2/${workspaceId}`,
    unsigned,
  );
  if (!signatureSchema.safeParse(signature).success || !signaturesMatch(signature, expectedSignature)) {
    throw new Error("Invalid owner-selection signature");
  }
  const questionKey = expandQuestionKey(compactKey);
  const requesterUserId = slackIdSchema.parse(requesterCandidate);
  nonceSchema.parse(nonce);
  const issuedAt = parseBase36Epoch(issuedAtText);
  const expiresAt = parseBase36Epoch(expiresAtText);
  validateTemporalWindow(issuedAt, expiresAt, currentEpochSeconds(trusted.now));
  return { workspaceId, questionKey, requesterUserId, issuedAt, expiresAt };
}

export function validateSelectedOwnerUserId(value: unknown): string {
  return slackIdSchema.parse(value);
}
