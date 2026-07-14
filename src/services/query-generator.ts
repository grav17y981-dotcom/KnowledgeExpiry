const STOP_WORDS = new Set([
  "a", "about", "an", "and", "are", "check", "changed", "correct", "current", "currently", "did", "do", "does", "for", "how", "i", "in", "instruction", "is", "it", "of", "our", "process", "replace", "replaced", "still", "the", "this", "to", "we", "what", "when", "where", "which", "who", "with", "you",
]);

function unique(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

export function generateSearchQueries(question: string): string[] {
  const normalized = question.replace(/\s+/g, " ").trim();
  if (!normalized) {
    return [];
  }

  const lower = normalized.toLowerCase();

  // Keep the demo's five required knowledge domains reliable without relying
  // on Slack search stemming. Each family uses one broad shared term plus one
  // focused variant, and the search service enforces the final two-query cap.
  if (/\b(?:deploy(?:ed|ment|ments|ing)?|heroku|vercel)\b/.test(lower)) {
    const namedTool = lower.match(/\b(heroku|vercel)\b/)?.[1];
    return unique([namedTool ?? "production", "production deployed"]);
  }

  if (/\b(?:laptop|equipment)\b/.test(lower)) {
    return ["laptop", "laptop requests"];
  }

  if (/\b(?:purchase|purchases|approval|approvals|approve|approves|owner|owns)\b/.test(lower)) {
    return ["purchase", "purchase approvals"];
  }

  if (/\b(?:company-secure|wi-?fi|wireless)\b/.test(lower)) {
    return ["company-secure", "wi-fi network"];
  }

  if (/\b(?:vendor|onboarding|intake)\b/.test(lower)) {
    return ["vendor", "vendor onboarding"];
  }

  const topicTerms = unique(
    normalized
      .replace(/[^a-zA-Z0-9\s-]/g, " ")
      .split(" ")
      .map((word) => word.toLowerCase())
      .filter((word) => word.length > 2 && !STOP_WORDS.has(word)),
  ).slice(0, 4);

  // Slack search proved more reliable with short keyword queries than with a
  // long OR expression. Use at most two independent topic terms as the safe
  // generic fallback.
  return topicTerms.slice(0, 2);
}
