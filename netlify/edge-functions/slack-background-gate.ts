import { handleSlackBackgroundGate } from "../../dist/src/platform/netlify-background-gate.js";

type NetlifyEnvironment = {
  env: { get(name: string): string | undefined };
};

type BackgroundGateContext = {
  next(request: Request): Promise<Response>;
};

function runtimeEnvironment(): NetlifyEnvironment | undefined {
  return (globalThis as typeof globalThis & { Netlify?: NetlifyEnvironment }).Netlify;
}

export default function slackBackgroundGate(
  request: Request,
  context: BackgroundGateContext,
): Promise<Response> {
  const environment = runtimeEnvironment();
  return handleSlackBackgroundGate(request, context, {
    backgroundSecret: environment?.env.get("NETLIFY_BACKGROUND_SECRET") ?? "",
  });
}

export const config = { path: "/internal/slack-background" };
