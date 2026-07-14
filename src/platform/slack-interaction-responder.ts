import type { RespondArguments } from "@slack/bolt";

const DEFAULT_RESPONSE_TIMEOUT_MILLISECONDS = 10_000;
const ALLOWED_RESPONSE_HOSTS = new Set(["hooks.slack.com", "hooks.slack-gov.com"]);

export type SlackInteractionResponderOptions = {
  fetch?: typeof fetch;
  timeoutMilliseconds?: number;
};

export class SlackInteractionResponseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SlackInteractionResponseError";
  }
}

/** Create an abortable, SSRF-restricted replacement for Bolt's unbounded responder. */
export function createSlackInteractionResponder(
  options: SlackInteractionResponderOptions = {},
): (responseUrl: string, response: string | RespondArguments) => Promise<void> {
  const timeout = options.timeoutMilliseconds ?? DEFAULT_RESPONSE_TIMEOUT_MILLISECONDS;
  if (!Number.isFinite(timeout) || timeout <= 0) {
    throw new Error("Slack interaction response timeout is invalid");
  }

  return async (responseUrl, response) => {
    let url: URL;
    try {
      url = new URL(responseUrl);
    } catch {
      throw new SlackInteractionResponseError("Slack interaction response URL is invalid");
    }
    if (url.protocol !== "https:" || !ALLOWED_RESPONSE_HOSTS.has(url.hostname)) {
      throw new SlackInteractionResponseError("Slack interaction response URL is not trusted");
    }

    const abortController = new AbortController();
    const timeoutId = setTimeout(() => abortController.abort(), timeout);
    try {
      const result = await (options.fetch ?? fetch)(url, {
        method: "POST",
        headers: { "content-type": "application/json; charset=utf-8" },
        body: JSON.stringify(typeof response === "string" ? { text: response } : response),
        redirect: "error",
        signal: abortController.signal,
      });
      if (!result.ok) throw new SlackInteractionResponseError("Slack interaction response was rejected");
    } catch (error) {
      if (error instanceof SlackInteractionResponseError) throw error;
      throw new SlackInteractionResponseError("Slack interaction response failed");
    } finally {
      clearTimeout(timeoutId);
    }
  };
}
