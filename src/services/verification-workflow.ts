import type {
  FreshnessAction,
  FreshnessActionValue,
} from "../schemas/verification-action.js";
import type { FreshnessResult, FreshnessStatus, SlackEvidence } from "../types.js";
import type {
  VerificationRecord,
  VerificationSaveInput,
} from "./verification-store.js";

function messageTimestampMs(messageTs: string): number | undefined {
  const seconds = Number(messageTs);
  return Number.isFinite(seconds) ? seconds * 1_000 : undefined;
}

function hasNewerCitedEvidence(
  result: FreshnessResult,
  currentEvidence: SlackEvidence[],
  verifiedAt: string,
): boolean {
  const verifiedAtMilliseconds = Date.parse(verifiedAt);
  const currentById = new Map(currentEvidence.map((item) => [item.id, item]));
  return result.evidence.some(({ sourceId }) => {
    const timestamp = messageTimestampMs(currentById.get(sourceId)?.messageTs ?? "");
    return timestamp !== undefined && timestamp > verifiedAtMilliseconds;
  });
}

type FreshnessDirection = "current" | "outdated" | "review";

function freshnessDirection(status: FreshnessStatus): FreshnessDirection {
  if (status === "verified_current" || status === "likely_current") return "current";
  if (status === "likely_outdated" || status === "superseded" || status === "obsolete") {
    return "outdated";
  }
  return "review";
}

function conflictsWithLiveResult(result: FreshnessResult, record: VerificationRecord): boolean {
  const liveDirection = freshnessDirection(result.status);
  const storedDirection = freshnessDirection(record.status);
  if (storedDirection === "review") return liveDirection !== "review";
  return liveDirection !== "review" && liveDirection !== storedDirection;
}

/**
 * Applies a minimal human decision only when current Slack evidence does not
 * supersede or contradict it. Evidence is always the fresh RTS response; no
 * stored source placeholders can be manufactured.
 */
export function applyPersistedVerification(
  result: FreshnessResult,
  currentEvidence: SlackEvidence[],
  record: VerificationRecord,
): {
  result: FreshnessResult;
  evidence: SlackEvidence[];
  verification?: { verifierUserId: string; verifiedAt: string };
  notice?: string;
} {
  if (
    hasNewerCitedEvidence(result, currentEvidence, record.verifiedAt)
    || conflictsWithLiveResult(result, record)
  ) {
    return {
      result,
      evidence: currentEvidence,
      notice: "A prior human verification exists, but newer or conflicting live Slack evidence is in control. Review the current sources.",
    };
  }

  return {
    result: {
      ...result,
      status: record.status,
      confidence: 1,
      reason: "A human verification decision is on record. All guidance and sources shown come from the current Slack search.",
    },
    evidence: currentEvidence,
    verification: {
      verifierUserId: record.verifierUserId,
      verifiedAt: record.verifiedAt,
    },
  };
}

export function verificationStatusForAction(
  action: FreshnessAction,
): VerificationSaveInput["status"] | undefined {
  switch (action) {
    case "mark_still_current": return "verified_current";
    case "mark_superseded": return "superseded";
    case "mark_obsolete": return "obsolete";
    case "mark_needs_review": return "needs_review";
    default: return undefined;
  }
}

/** Authorizes only identities covered by the server-authenticated action HMAC. */
export function isAuthorizedForAction(
  actorUserId: string,
  action: FreshnessAction,
  context: Pick<FreshnessActionValue, "requesterUserId" | "ownerUserId">,
): boolean {
  if (action === "request_confirmation" || action === "dismiss") {
    return actorUserId === context.requesterUserId;
  }
  if (action === "not_owner") {
    return actorUserId === context.ownerUserId;
  }
  return actorUserId === context.requesterUserId || actorUserId === context.ownerUserId;
}

export function createVerificationSaveInput(
  context: Pick<FreshnessActionValue, "workspaceId" | "questionKey">,
  status: VerificationSaveInput["status"],
  verifierUserId: string,
): VerificationSaveInput {
  return {
    workspaceId: context.workspaceId,
    questionKey: context.questionKey,
    status,
    verifierUserId,
  };
}
