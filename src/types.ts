export const FRESHNESS_STATUSES = [
  "verified_current",
  "likely_current",
  "needs_review",
  "likely_outdated",
  "superseded",
  "obsolete",
  "insufficient_evidence",
] as const;

export type FreshnessStatus = (typeof FRESHNESS_STATUSES)[number];

export type SlackEvidence = {
  id: string;
  channelId: string;
  messageTs: string;
  permalink?: string;
  authorUserId?: string;
  isAuthorBot?: boolean;
  messageSubtype?: string;
  eventType?: string;
  text: string;
  createdAt?: string;
  sourceType: "message" | "file" | "other";
  queryMatched?: string;
};

export type EvidenceRole = "original" | "supporting" | "contradicting" | "replacement" | "verification";

export type FreshnessResult = {
  topic: string;
  status: FreshnessStatus;
  confidence: number;
  originalGuidance?: string;
  currentGuidance?: string;
  reason: string;
  suggestedOwnerUserId?: string;
  suggestedOwnerName?: string;
  evidence: Array<{ sourceId: string; role: EvidenceRole }>;
};
