import { createHash } from "node:crypto";
import { z } from "zod";

/** Human-selected states that may be retained outside Slack. */
export const VERIFICATION_STATUSES = [
  "verified_current",
  "superseded",
  "obsolete",
  "needs_review",
] as const;

export const DEFAULT_VERIFICATION_RETENTION_MS = 90 * 24 * 60 * 60 * 1_000;

const NonEmptyIdSchema = z.string().trim().min(1).max(255);
const QuestionSchema = z.string().trim().min(1).max(2_000);
export const QuestionKeySchema = z.string().regex(/^q1:[a-f0-9]{64}$/u);

const IsoDateTimeSchema = z.string().refine(
  (value) => {
    const parsed = new Date(value);
    return !Number.isNaN(parsed.valueOf()) && parsed.toISOString() === value;
  },
  { message: "Expected a canonical ISO-8601 UTC timestamp" },
);

export const VerificationSaveInputSchema = z.object({
  workspaceId: NonEmptyIdSchema,
  questionKey: QuestionKeySchema,
  status: z.enum(VERIFICATION_STATUSES),
  verifierUserId: NonEmptyIdSchema,
}).strict();

export type VerificationSaveInput = z.infer<typeof VerificationSaveInputSchema>;

export const VerificationLookupInputSchema = z.object({
  workspaceId: NonEmptyIdSchema,
  questionKey: QuestionKeySchema,
}).strict();

export type VerificationLookupInput = z.infer<typeof VerificationLookupInputSchema>;

export const VerificationRecordSchema = VerificationSaveInputSchema.extend({
  verifiedAt: IsoDateTimeSchema,
}).strict();

export type VerificationRecord = z.infer<typeof VerificationRecordSchema>;

export type VerificationSaveResult =
  | { outcome: "saved"; record: VerificationRecord }
  | { outcome: "unavailable"; reason: VerificationUnavailableReason };

export type VerificationLookupResult =
  | { outcome: "found"; record: VerificationRecord }
  | { outcome: "not_found" }
  | { outcome: "unavailable"; reason: VerificationUnavailableReason };

export const VERIFICATION_UNAVAILABLE_REASONS = [
  "not_configured",
  "temporarily_unavailable",
] as const;

export type VerificationUnavailableReason = (typeof VERIFICATION_UNAVAILABLE_REASONS)[number];

/**
 * Durable verification is deliberately zero-copy with respect to Slack search:
 * implementations may retain only the fields accepted by the strict schemas.
 */
export interface VerificationStore {
  readonly available: boolean;
  save(input: VerificationSaveInput): Promise<VerificationSaveResult>;
  findLatest(input: VerificationLookupInput): Promise<VerificationLookupResult>;
}

/**
 * Normalize only presentation-insensitive differences. We intentionally do not
 * stem, reorder, or semantically rewrite words because that could merge distinct
 * questions and surface a verification for the wrong guidance.
 */
export function canonicalizeQuestion(question: string): string {
  const parsed = QuestionSchema.parse(question);
  const canonical = parsed
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/gu, " ")
    .replace(/[.!?;:]+$/gu, "")
    .trim();

  if (canonical.length === 0) {
    throw new Error("Question must contain at least one non-punctuation character");
  }

  return canonical;
}

/** One-way, versioned correlation key; raw Slack question text is never stored. */
export function createQuestionKey(question: string): string {
  const canonical = canonicalizeQuestion(question);
  return `q1:${createHash("sha256").update(canonical, "utf8").digest("hex")}`;
}

function storageKey(workspaceId: string, questionKey: string): string {
  return JSON.stringify([workspaceId, questionKey]);
}

function copyRecord(record: VerificationRecord): VerificationRecord {
  return VerificationRecordSchema.parse(record);
}

function validateRetentionMilliseconds(value: number): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error("Verification retention must be a positive safe integer");
  }
  return value;
}

export type InMemoryVerificationStoreOptions = {
  now?: () => Date;
  retentionMilliseconds?: number;
};

/** Process-local implementation with the same minimal record and retention rules. */
export class InMemoryVerificationStore implements VerificationStore {
  readonly available = true;
  readonly #records = new Map<string, VerificationRecord>();
  readonly #now: () => Date;
  readonly #retentionMilliseconds: number;

  constructor(options: InMemoryVerificationStoreOptions = {}) {
    this.#now = options.now ?? (() => new Date());
    this.#retentionMilliseconds = validateRetentionMilliseconds(
      options.retentionMilliseconds ?? DEFAULT_VERIFICATION_RETENTION_MS,
    );
  }

  #deleteExpired(nowMilliseconds: number): void {
    const cutoff = nowMilliseconds - this.#retentionMilliseconds;
    for (const [key, record] of this.#records) {
      if (Date.parse(record.verifiedAt) <= cutoff) this.#records.delete(key);
    }
  }

  async save(rawInput: VerificationSaveInput): Promise<VerificationSaveResult> {
    const input = VerificationSaveInputSchema.parse(rawInput);
    const now = this.#now();
    this.#deleteExpired(now.valueOf());
    const record = VerificationRecordSchema.parse({
      ...input,
      verifiedAt: now.toISOString(),
    });

    this.#records.set(storageKey(input.workspaceId, input.questionKey), copyRecord(record));
    return { outcome: "saved", record: copyRecord(record) };
  }

  async findLatest(rawInput: VerificationLookupInput): Promise<VerificationLookupResult> {
    const input = VerificationLookupInputSchema.parse(rawInput);
    this.#deleteExpired(this.#now().valueOf());
    const record = this.#records.get(storageKey(input.workspaceId, input.questionKey));
    return record
      ? { outcome: "found", record: copyRecord(record) }
      : { outcome: "not_found" };
  }
}

/** Search remains available while verification truthfully reports no persistence. */
export class UnavailableVerificationStore implements VerificationStore {
  readonly available = false;
  readonly #reason: VerificationUnavailableReason;

  constructor(reason: VerificationUnavailableReason = "not_configured") {
    this.#reason = z.enum(VERIFICATION_UNAVAILABLE_REASONS).parse(reason);
  }

  async save(rawInput: VerificationSaveInput): Promise<VerificationSaveResult> {
    VerificationSaveInputSchema.parse(rawInput);
    return { outcome: "unavailable", reason: this.#reason };
  }

  async findLatest(rawInput: VerificationLookupInput): Promise<VerificationLookupResult> {
    VerificationLookupInputSchema.parse(rawInput);
    return { outcome: "unavailable", reason: this.#reason };
  }
}
