import { handleSlackIngress } from "../../dist/src/platform/netlify-slack-ingress.js";

type NetlifyEnvironment = {
  env: { get(name: string): string | undefined };
};

function runtimeEnvironment(): NetlifyEnvironment | undefined {
  return (globalThis as typeof globalThis & { Netlify?: NetlifyEnvironment }).Netlify;
}

export default function slackIngress(request: Request): Promise<Response> {
  const environment = runtimeEnvironment();
  return handleSlackIngress(request, {
    signingSecret: environment?.env.get("SLACK_SIGNING_SECRET") ?? "",
    backgroundSecret: environment?.env.get("NETLIFY_BACKGROUND_SECRET") ?? "",
  });
}

export const config = { path: "/slack/events" };
