import type { FreshnessResult, SlackEvidence } from "../types.js";

const SUPERSESSION_PATTERN = /\b(this replaces|replaces? (the )?(old|previous)|no longer use|no longer monitored|moved to|new process|starting today|deprecated|retired|ignore (the )?previous|use this instead)\b/i;
const OWNERSHIP_PATTERN = /\b(now owns|now approves|moved to another department|takes over|new owner|responsible for)\b/i;
const CURRENT_PATTERN = /\b(remains the correct|still current|no changes are planned|continues to be)\b/i;
const VERSION_PATTERN = /\b(?:api\s+)?v(?:ersion)?\s*(\d+(?:\.\d+)*)\b/i;
const GUIDANCE_PATTERN = /\b(use|run|deploy(?:ed|ment|ments|ing)?|submit|approv(?:e|es|ed|al)|request|contact|access|process|policy|guidance|instructions?|retired|deprecated|replaced|moved|now|current|remains|network|version|form|owner|responsible|handled)\b/i;
const SYSTEM_SUBTYPES = new Set([
  "bot_add",
  "bot_remove",
  "channel_archive",
  "channel_join",
  "channel_leave",
  "channel_name",
  "channel_purpose",
  "channel_topic",
  "channel_unarchive",
  "group_archive",
  "group_join",
  "group_leave",
  "group_name",
  "group_purpose",
  "group_topic",
  "message_deleted",
  "tombstone",
]);
const SYSTEM_TEXT_PATTERNS = [
  /\bhas joined (?:the )?(?:channel|conversation)\b/i,
  /\bhas left (?:the )?(?:channel|conversation)\b/i,
  /\b(?:created|renamed|archived|unarchived) (?:this|the) channel\b/i,
  /\b(?:set|changed) (?:the )?(?:channel )?(?:topic|purpose)\b/i,
  /\b(?:added|removed) (?:an? )?(?:app|bot|integration)\b/i,
];
const TOPIC_STOP_WORDS = new Set([
  "about", "and", "are", "check", "current", "did", "do", "does", "for", "from", "guidance", "how", "instruction", "is", "it", "our", "process", "still", "that", "the", "this", "to", "what", "when", "whether", "who", "with",
]);
const CURRENT_GENERIC_TOKENS = new Set([
  "access", "after", "and", "answer", "are", "correct", "current", "currently", "deploy", "deployed",
  "deployment", "deployments", "employees", "for", "from", "guidance", "has", "have", "information",
  "handled", "instruction", "instructions", "network", "now", "office", "our", "planned", "process",
  "production", "remains", "required", "responsible", "service", "starting", "still", "system", "the",
  "this", "through", "today", "tool", "use", "using", "was", "were", "wi-fi", "wifi", "with",
]);
const CLAIM_SCOPE_STOP_WORDS = new Set([
  ...TOPIC_STOP_WORDS,
  "after", "are", "before", "correct", "currently", "deprecated", "deploy", "deployed", "deployment",
  "deployments", "for", "handled", "has", "have", "instruction", "instructions", "moved", "new", "now",
  "old", "older", "owner", "planned", "previous", "remains", "replaced", "responsible", "retired", "run",
  "starting", "still", "submit", "submitted", "takes", "through", "today", "use", "used", "using", "via",
  "was", "were",
]);
const CLAIM_FAMILY_PATTERNS = {
  deployment: /\b(deploy(?:ed|ment|ments|ing)?|pipeline|release)\b/i,
  request: /\b(form|intake|onboard(?:ing)?|request(?:s|ed|ing)?|submit(?:ted|ting)?)\b/i,
  ownership: /\b(approv(?:e|es|ed|al|als)|owner|owns|responsib(?:le|ility)|takes over)\b/i,
  access: /\b(access|contact|credential|permission)\b/i,
  network: /\b(network|wi-fi|wifi)\b/i,
  version: /\b(api|sdk|version|v\d+(?:\.\d+)*)\b/i,
} as const;

function timestamp(evidence: SlackEvidence): number {
  const value = Number(evidence.messageTs);
  return Number.isFinite(value) ? value : 0;
}

function clip(value: string, length = 220): string {
  return value.length <= length ? value : `${value.slice(0, length - 1).trimEnd()}…`;
}

function isSystemMessage(evidence: SlackEvidence): boolean {
  if (evidence.isAuthorBot || SYSTEM_SUBTYPES.has(evidence.messageSubtype ?? "")) {
    return true;
  }

  return SYSTEM_TEXT_PATTERNS.some((pattern) => pattern.test(evidence.text));
}

function isSubstantiveGuidance(evidence: SlackEvidence): boolean {
  const words = evidence.text.match(/[\p{L}\p{N}][\p{L}\p{N}-]*/gu) ?? [];
  return words.length >= 3 && GUIDANCE_PATTERN.test(evidence.text);
}

function topicTokens(question: string): string[] {
  const words = question.toLowerCase().match(/[a-z0-9-]+/g) ?? [];
  return [...new Set(words.filter((word) => word.length >= 4 && !TOPIC_STOP_WORDS.has(word)))];
}

function textMatchesTopic(text: string, token: string): boolean {
  const stem = token.slice(0, Math.min(5, token.length));
  const words = text.toLowerCase().match(/[a-z0-9-]+/g) ?? [];
  return words.some((word) => word.startsWith(stem));
}

function extractVersion(text: string): string | undefined {
  return text.match(VERSION_PATTERN)?.[1];
}

function extractToolTarget(text: string): string | undefined {
  const match = text.match(/\b(?:through|via|using)\s+(?:the\s+)?([a-z][a-z0-9._-]*)/i)
    ?? text.match(/\buse\s+(?:the\s+)?([a-z][a-z0-9._-]*)/i);
  const target = match?.[1]?.toLowerCase().replace(/[._-]+$/u, "");
  return target && !new Set(["old", "older", "our", "previous", "this"]).has(target)
    ? target
    : undefined;
}

function directContradictionKind(original: SlackEvidence, candidate: SlackEvidence): "tool" | "version" | undefined {
  const originalVersion = extractVersion(original.text);
  const candidateVersion = extractVersion(candidate.text);
  if (originalVersion && candidateVersion && originalVersion !== candidateVersion) {
    return "version";
  }

  const originalTool = extractToolTarget(original.text);
  const candidateTool = extractToolTarget(candidate.text);
  return originalTool && candidateTool && originalTool !== candidateTool ? "tool" : undefined;
}

function salientEntityTokens(text: string): Set<string> {
  const tokens = text.toLowerCase().match(/[a-z0-9][a-z0-9._-]*/g) ?? [];
  return new Set(tokens
    .map((token) => token.replace(/[._-]+$/u, ""))
    .filter((token) => token.length >= 3 && !/^\d+$/u.test(token) && !CURRENT_GENERIC_TOKENS.has(token)));
}

function confirmsSameEntity(original: SlackEvidence, candidate: SlackEvidence): boolean {
  const originalVersion = extractVersion(original.text);
  const candidateVersion = extractVersion(candidate.text);
  if (originalVersion && candidateVersion) return originalVersion === candidateVersion;

  const originalTool = extractToolTarget(original.text);
  const candidateTool = extractToolTarget(candidate.text);
  if (originalTool && candidateTool) return originalTool === candidateTool;

  const originalEntities = salientEntityTokens(original.text);
  return [...salientEntityTokens(candidate.text)].some((token) => originalEntities.has(token));
}

function claimFamilies(text: string): Set<string> {
  return new Set(Object.entries(CLAIM_FAMILY_PATTERNS)
    .filter(([, pattern]) => pattern.test(text))
    .map(([family]) => family));
}

function claimScopeTokens(text: string): Set<string> {
  const words = text.toLowerCase().match(/[a-z0-9][a-z0-9-]*/g) ?? [];
  return new Set(words
    .filter((word) => word.length >= 4 && !CLAIM_SCOPE_STOP_WORDS.has(word))
    .map((word) => word.slice(0, Math.min(5, word.length))));
}

function refersToSameClaim(original: SlackEvidence, candidate: SlackEvidence): boolean {
  const originalEntities = salientEntityTokens(original.text);
  if ([...salientEntityTokens(candidate.text)].some((token) => originalEntities.has(token))) {
    return true;
  }

  const originalFamilies = claimFamilies(original.text);
  const sharedFamily = [...claimFamilies(candidate.text)]
    .some((family) => originalFamilies.has(family));
  if (!sharedFamily) return false;

  const originalScope = claimScopeTokens(original.text);
  return [...claimScopeTokens(candidate.text)].some((token) => originalScope.has(token));
}

type OwnerResolution = {
  userId?: string;
  name?: string;
};

function resolveNamedOwner(text: string): OwnerResolution {
  const mentionedOwner = text.match(/<@([A-Z0-9]+)>\s+(?:now\s+)?(?:owns|approves|takes over|is responsible for)\b/i)?.[1];
  const namePattern = /([\p{Lu}][\p{L}'’.-]+(?:\s+[\p{Lu}][\p{L}'’.-]+)?)/u;
  const leadingName = text.match(new RegExp(`${namePattern.source}\\s+(?:now\\s+)?(?:owns|approves|takes over|is responsible for)\\b`, "u"))?.[1];
  const assignedName = text.match(new RegExp(`\\b(?:new owner is|responsibility (?:has )?moved to|owned by|approved by)\\s+${namePattern.source}`, "iu"))?.[1];

  return {
    userId: mentionedOwner,
    name: leadingName ?? assignedName,
  };
}

function selectRelevantGuidance(question: string, evidence: SlackEvidence[]): SlackEvidence[] {
  const validEvidence = evidence.filter((item) => !isSystemMessage(item) && isSubstantiveGuidance(item));
  const tokens = topicTokens(question);
  if (tokens.length === 0) {
    return validEvidence;
  }

  const scored = validEvidence.map((item) => ({
    item,
    matches: tokens.filter((token) => textMatchesTopic(item.text, token)).length,
  }));
  const bestMatchCount = Math.max(0, ...scored.map(({ matches }) => matches));
  const minimumTopicMatches = Math.min(2, bestMatchCount);
  return minimumTopicMatches === 0
    ? []
    : scored
      .filter(({ matches }) => matches >= minimumTopicMatches)
      .map(({ item }) => item);
}

export function evaluateFreshness(question: string, evidence: SlackEvidence[]): FreshnessResult {
  const topic = question.trim() || "Slack guidance";
  const relevantEvidence = selectRelevantGuidance(topic, evidence);
  if (relevantEvidence.length === 0) {
    return {
      topic,
      status: "insufficient_evidence",
      confidence: 0.05,
      reason: "I could not find enough relevant Slack guidance to determine whether this information is current.",
      evidence: [],
    };
  }

  const chronological = [...relevantEvidence].sort((left, right) => timestamp(left) - timestamp(right));
  // Real-Time Search context messages can omit author metadata. They remain
  // useful as supporting or replacement evidence, but the cited original must
  // still be a human-authored message with a Slack user ID.
  const originalIndex = chronological.findIndex((item) => Boolean(item.authorUserId));
  if (originalIndex === -1) {
    return {
      topic,
      status: "insufficient_evidence",
      confidence: 0.05,
      reason: "I found relevant Slack text but could not identify a human-authored original guidance message.",
      evidence: [],
    };
  }

  const original = chronological[originalIndex];
  const newer = chronological.slice(originalIndex + 1);
  const decisiveSignal = [...newer].reverse().map((item) => {
    const sameClaim = refersToSameClaim(original, item);
    if (sameClaim && OWNERSHIP_PATTERN.test(item.text)) {
      return { kind: "ownership" as const, item };
    }
    if (sameClaim && SUPERSESSION_PATTERN.test(item.text)) {
      return { kind: "replacement" as const, item };
    }
    const contradiction = directContradictionKind(original, item);
    if (sameClaim && contradiction) {
      return { kind: "contradiction" as const, item, contradiction };
    }
    if (CURRENT_PATTERN.test(item.text) && confirmsSameEntity(original, item)) {
      return { kind: "current" as const, item };
    }
    return undefined;
  }).find((signal) => signal !== undefined);

  const replacement = decisiveSignal?.kind === "replacement" ? decisiveSignal.item : undefined;
  const ownershipChange = decisiveSignal?.kind === "ownership" ? decisiveSignal.item : undefined;
  const currentConfirmation = decisiveSignal?.kind === "current" ? decisiveSignal.item : undefined;
  const directContradiction = decisiveSignal?.kind === "contradiction"
    ? { item: decisiveSignal.item, kind: decisiveSignal.contradiction }
    : undefined;

  if (replacement) {
    return {
      topic,
      status: "superseded",
      confidence: 0.91,
      originalGuidance: clip(original.text),
      currentGuidance: clip(replacement.text),
      reason: "A newer Slack message explicitly replaces, retires, or deprecates the earlier guidance.",
      suggestedOwnerUserId: replacement.authorUserId,
      evidence: [
        { sourceId: original.id, role: "original" },
        { sourceId: replacement.id, role: "replacement" },
      ],
    };
  }

  if (ownershipChange) {
    const owner = resolveNamedOwner(ownershipChange.text);
    return {
      topic,
      status: "likely_outdated",
      confidence: 0.78,
      originalGuidance: clip(original.text),
      currentGuidance: clip(ownershipChange.text),
      reason: "A newer Slack message indicates that ownership or approval responsibility changed.",
      suggestedOwnerUserId: owner.userId,
      suggestedOwnerName: owner.name,
      evidence: [
        { sourceId: original.id, role: "original" },
        { sourceId: ownershipChange.id, role: "contradicting" },
      ],
    };
  }

  if (currentConfirmation) {
    return {
      topic,
      status: "likely_current",
      confidence: 0.75,
      originalGuidance: clip(original.text),
      currentGuidance: clip(currentConfirmation.text),
      reason: "A newer Slack message explicitly confirms that the guidance remains current.",
      suggestedOwnerUserId: currentConfirmation.authorUserId,
      evidence: [
        { sourceId: original.id, role: "original" },
        { sourceId: currentConfirmation.id, role: "supporting" },
      ],
    };
  }

  if (directContradiction) {
    return {
      topic,
      status: "likely_outdated",
      confidence: directContradiction.kind === "version" ? 0.86 : 0.82,
      originalGuidance: clip(original.text),
      currentGuidance: clip(directContradiction.item.text),
      reason: directContradiction.kind === "version"
        ? "A newer Slack message gives a different version for the same guidance."
        : "A newer Slack message gives a different tool or service for the same guidance.",
      suggestedOwnerUserId: directContradiction.item.authorUserId,
      evidence: [
        { sourceId: original.id, role: "original" },
        { sourceId: directContradiction.item.id, role: "contradicting" },
      ],
    };
  }

  const supportingEvidence = chronological
    .filter((item) => item.id !== original.id && refersToSameClaim(original, item))
    .slice(-2);
  return {
    topic,
    status: "needs_review",
    confidence: relevantEvidence.length === 1 ? 0.35 : 0.45,
    originalGuidance: clip(original.text),
    reason: relevantEvidence.length === 1
      ? "I found one relevant answer but no newer confirmation or contradiction. An owner should review it."
      : "I found relevant Slack messages but no explicit replacement, contradiction, or confirmation. An owner should review them.",
    suggestedOwnerUserId: original.authorUserId,
    evidence: [
      { sourceId: original.id, role: "original" },
      ...supportingEvidence.map((item) => ({ sourceId: item.id, role: "supporting" as const })),
    ],
  };
}
