import type { App as BoltApp, Receiver } from "@slack/bolt";

export type SlackDeliveryRetry = {
  retryNum?: number;
  retryReason?: string;
};

export type BoltDispatchResult = {
  acknowledged: boolean;
};

/**
 * Minimal receiver for queue/background runtimes.
 *
 * The public HTTP ingress has already authenticated and acknowledged Slack before
 * this receiver is used. This class only bridges a validated payload into Bolt's
 * middleware/listener pipeline; it never opens a socket or HTTP server.
 */
export class BoltBackgroundReceiver implements Receiver {
  #app?: BoltApp;

  init(app: BoltApp): void {
    this.#app = app;
  }

  async start(): Promise<void> {
    // Netlify invokes the exported function; there is no long-lived server to start.
  }

  async stop(): Promise<void> {
    // There is no transport resource owned by this receiver.
  }

  async dispatch(
    body: Record<string, unknown>,
    retry: SlackDeliveryRetry = {},
  ): Promise<BoltDispatchResult> {
    if (!this.#app) throw new Error("Bolt background receiver has not been initialized");

    let acknowledged = false;
    await this.#app.processEvent({
      body,
      retryNum: retry.retryNum,
      retryReason: retry.retryReason,
      ack: async (response?: unknown) => {
        if (acknowledged) {
          throw new Error("Slack delivery was acknowledged more than once");
        }
        if (response !== undefined) {
          throw new Error("Background transport cannot return an acknowledgement body");
        }
        acknowledged = true;
      },
    });

    return { acknowledged };
  }
}
