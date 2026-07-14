import { randomUUID } from "node:crypto";
import { z } from "zod";

const WorkspaceIdSchema = z.string().trim().min(1).max(255);
const DeliveryIdSchema = z.string().trim().min(1).max(512);
const LeaseTokenSchema = z.string().trim().min(1).max(255);

export const DEFAULT_SLACK_EVENT_RETENTION_MS = 24 * 60 * 60 * 1_000;
// Long enough for the bounded cold message/action path, while still expiring
// before Netlify's final background retry (about three minutes after enqueue).
export const DEFAULT_SLACK_EVENT_LEASE_MS = 150 * 1_000;

export const SlackEventDeduplicationBeginInputSchema = z.object({
  workspaceId: WorkspaceIdSchema,
  deliveryId: DeliveryIdSchema,
}).strict();

export const SlackEventDeduplicationLeaseInputSchema = SlackEventDeduplicationBeginInputSchema.extend({
  leaseToken: LeaseTokenSchema,
}).strict();

export type SlackEventDeduplicationBeginInput = z.infer<
  typeof SlackEventDeduplicationBeginInputSchema
>;
export type SlackEventDeduplicationLeaseInput = z.infer<
  typeof SlackEventDeduplicationLeaseInputSchema
>;

export type SlackEventDeduplicationBeginResult =
  | { outcome: "acquired"; leaseToken: string }
  | { outcome: "duplicate" }
  | { outcome: "busy" }
  | { outcome: "unavailable"; reason: "temporarily_unavailable" };

export type SlackEventDeduplicationCompleteResult =
  | { outcome: "completed" }
  | { outcome: "lease_lost" }
  | { outcome: "unavailable"; reason: "temporarily_unavailable" };

export type SlackEventDeduplicationFailResult =
  | { outcome: "released" }
  | { outcome: "lease_lost" }
  | { outcome: "unavailable"; reason: "temporarily_unavailable" };

/**
 * Coordinates retry-safe Slack processing. A delivery is a duplicate only
 * after successful completion; failed work can be retried immediately, while
 * abandoned processing can be taken over after its lease expires.
 */
export interface SlackEventDeduplicationStore {
  begin(
    input: SlackEventDeduplicationBeginInput,
  ): Promise<SlackEventDeduplicationBeginResult>;
  complete(
    input: SlackEventDeduplicationLeaseInput,
  ): Promise<SlackEventDeduplicationCompleteResult>;
  fail(
    input: SlackEventDeduplicationLeaseInput,
  ): Promise<SlackEventDeduplicationFailResult>;
}

export type InMemorySlackEventDeduplicationStoreOptions = {
  now?: () => Date;
  retentionMs?: number;
  leaseMs?: number;
  createLeaseToken?: () => string;
};

type InMemoryDeliveryRecord =
  | {
    status: "processing";
    leaseToken: string;
    leaseExpiresAt: number;
    expiresAt: number;
  }
  | {
    status: "completed" | "failed";
    expiresAt: number;
  };

export function validatePositiveSafeInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${label} must be a positive safe integer`);
  }
  return value;
}

function storageKey(workspaceId: string, deliveryId: string): string {
  return JSON.stringify([workspaceId, deliveryId]);
}

function readNow(now: () => Date): { date: Date; milliseconds: number } {
  const date = now();
  const milliseconds = date.valueOf();
  if (!Number.isFinite(milliseconds)) {
    throw new Error("Slack event lifecycle clock returned an invalid date");
  }
  return { date, milliseconds };
}

/** Process-local implementation for tests and non-durable local development. */
export class InMemorySlackEventDeduplicationStore
implements SlackEventDeduplicationStore {
  readonly #records = new Map<string, InMemoryDeliveryRecord>();
  readonly #now: () => Date;
  readonly #retentionMs: number;
  readonly #leaseMs: number;
  readonly #createLeaseToken: () => string;

  constructor(options: InMemorySlackEventDeduplicationStoreOptions = {}) {
    this.#now = options.now ?? (() => new Date());
    this.#retentionMs = validatePositiveSafeInteger(
      options.retentionMs ?? DEFAULT_SLACK_EVENT_RETENTION_MS,
      "Slack event retention",
    );
    this.#leaseMs = validatePositiveSafeInteger(
      options.leaseMs ?? DEFAULT_SLACK_EVENT_LEASE_MS,
      "Slack event lease",
    );
    this.#createLeaseToken = options.createLeaseToken ?? randomUUID;
  }

  async begin(
    rawInput: SlackEventDeduplicationBeginInput,
  ): Promise<SlackEventDeduplicationBeginResult> {
    const input = SlackEventDeduplicationBeginInputSchema.parse(rawInput);
    const { milliseconds: now } = readNow(this.#now);
    this.#cleanupExpired(now);

    const key = storageKey(input.workspaceId, input.deliveryId);
    const existing = this.#records.get(key);
    if (existing?.status === "completed") return { outcome: "duplicate" };
    if (
      existing?.status === "processing"
      && existing.leaseExpiresAt > now
    ) {
      return { outcome: "busy" };
    }

    const leaseToken = LeaseTokenSchema.parse(this.#createLeaseToken());
    this.#records.set(key, {
      status: "processing",
      leaseToken,
      leaseExpiresAt: now + this.#leaseMs,
      expiresAt: now + this.#retentionMs,
    });
    return { outcome: "acquired", leaseToken };
  }

  async complete(
    rawInput: SlackEventDeduplicationLeaseInput,
  ): Promise<SlackEventDeduplicationCompleteResult> {
    const input = SlackEventDeduplicationLeaseInputSchema.parse(rawInput);
    const { milliseconds: now } = readNow(this.#now);
    const key = storageKey(input.workspaceId, input.deliveryId);
    const existing = this.#records.get(key);
    if (
      existing?.status !== "processing"
      || existing.leaseToken !== input.leaseToken
    ) {
      return { outcome: "lease_lost" };
    }

    this.#records.set(key, {
      status: "completed",
      expiresAt: now + this.#retentionMs,
    });
    return { outcome: "completed" };
  }

  async fail(
    rawInput: SlackEventDeduplicationLeaseInput,
  ): Promise<SlackEventDeduplicationFailResult> {
    const input = SlackEventDeduplicationLeaseInputSchema.parse(rawInput);
    const { milliseconds: now } = readNow(this.#now);
    const key = storageKey(input.workspaceId, input.deliveryId);
    const existing = this.#records.get(key);
    if (
      existing?.status !== "processing"
      || existing.leaseToken !== input.leaseToken
    ) {
      return { outcome: "lease_lost" };
    }

    this.#records.set(key, {
      status: "failed",
      expiresAt: now + this.#retentionMs,
    });
    return { outcome: "released" };
  }

  #cleanupExpired(now: number): void {
    for (const [key, record] of this.#records) {
      if (record.expiresAt <= now) this.#records.delete(key);
    }
  }
}
