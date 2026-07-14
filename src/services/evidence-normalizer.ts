import type { SlackEvidence } from "../types.js";

type SearchMessage = {
  channel_id?: unknown;
  message_ts?: unknown;
  ts?: unknown;
  content?: unknown;
  text?: unknown;
  permalink?: unknown;
  user_id?: unknown;
  author_user_id?: unknown;
  author_id?: unknown;
  is_author_bot?: unknown;
  subtype?: unknown;
  event_type?: unknown;
  type?: unknown;
  context_messages?: {
    before?: unknown;
    after?: unknown;
  };
};

function asText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function normalizeOne(
  message: SearchMessage,
  queryMatched: string,
  inheritedChannelId?: string,
): SlackEvidence | undefined {
  const channelId = asText(message.channel_id) ?? inheritedChannelId;
  const messageTs = asText(message.message_ts) ?? asText(message.ts);
  const text = asText(message.content) ?? asText(message.text);
  if (!channelId || !messageTs || !text) {
    return undefined;
  }

  return {
    id: `${channelId}:${messageTs}`,
    channelId,
    messageTs,
    permalink: asText(message.permalink),
    authorUserId: asText(message.author_user_id) ?? asText(message.user_id) ?? asText(message.author_id),
    isAuthorBot: message.is_author_bot === true,
    messageSubtype: asText(message.subtype),
    eventType: asText(message.event_type) ?? asText(message.type),
    text,
    createdAt: Number.isFinite(Number(messageTs)) ? new Date(Number(messageTs) * 1000).toISOString() : undefined,
    sourceType: "message",
    queryMatched,
  };
}

export function normalizeEvidence(messages: unknown, queryMatched: string): SlackEvidence[] {
  if (!Array.isArray(messages)) {
    return [];
  }

  const evidence = messages.flatMap((message) => {
    if (typeof message !== "object" || message === null) {
      return [];
    }

    const result = message as SearchMessage;
    const primary = normalizeOne(result, queryMatched);
    const channelId = primary?.channelId ?? asText(result.channel_id);
    const context = [result.context_messages?.before, result.context_messages?.after]
      .filter(Array.isArray)
      .flatMap((items) => items as unknown[])
      .flatMap((item) => (typeof item === "object" && item !== null
        ? [normalizeOne(item as SearchMessage, queryMatched, channelId)]
        : []))
      .filter((item): item is SlackEvidence => item !== undefined);

    return primary ? [primary, ...context] : context;
  });

  return deduplicateEvidence(evidence);
}

export function deduplicateEvidence(evidence: SlackEvidence[]): SlackEvidence[] {
  const byId = new Map<string, SlackEvidence>();
  for (const item of evidence) {
    const existing = byId.get(item.id);
    byId.set(item.id, existing ? {
      ...existing,
      ...item,
      permalink: item.permalink ?? existing.permalink,
      authorUserId: item.authorUserId ?? existing.authorUserId,
      messageSubtype: item.messageSubtype ?? existing.messageSubtype,
      eventType: item.eventType ?? existing.eventType,
    } : item);
  }
  return [...byId.values()];
}
