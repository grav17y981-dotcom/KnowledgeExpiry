import { z } from "zod";
import { FRESHNESS_STATUSES, type FreshnessResult, type SlackEvidence } from "../types.js";

const evidenceRoles = [
  "original",
  "supporting",
  "contradicting",
  "replacement",
  "verification",
] as const;

const optionalText = z.string().trim().min(1).max(10_000).optional();

export const FreshnessResultSchema = z.object({
  topic: z.string().trim().min(1).max(2_000),
  status: z.enum(FRESHNESS_STATUSES),
  confidence: z.number().min(0).max(1),
  originalGuidance: optionalText,
  currentGuidance: optionalText,
  reason: z.string().trim().min(1).max(2_000),
  suggestedOwnerUserId: z.string().trim().min(1).max(255).optional(),
  suggestedOwnerName: z.string().trim().min(1).max(255).optional(),
  evidence: z.array(z.object({
    sourceId: z.string().trim().min(1).max(300),
    role: z.enum(evidenceRoles),
  }).strict()).max(40),
}).strict();

/** Runtime-validates every result and rejects citations outside retrieved evidence. */
export function validateFreshnessResult(
  candidate: unknown,
  evidence: readonly Pick<SlackEvidence, "id">[],
): FreshnessResult {
  const result = FreshnessResultSchema.parse(candidate);
  const knownIds = new Set(evidence.map(({ id }) => id));
  const unknownIds = [...new Set(result.evidence
    .map(({ sourceId }) => sourceId)
    .filter((sourceId) => !knownIds.has(sourceId)))];
  if (unknownIds.length > 0) {
    throw new Error(`Freshness result cited unknown evidence ID(s): ${unknownIds.join(", ")}`);
  }
  return result;
}

