import { getDefaultNetlifyBackgroundRuntime } from "../../dist/src/platform/netlify-background-runtime.js";
import { handleNetlifySlackBackground } from "../../dist/src/platform/netlify-background-handler.js";

export default async function slackBackground(request) {
  await handleNetlifySlackBackground(request, {
    backgroundSecret: process.env.NETLIFY_BACKGROUND_SECRET ?? "",
    getRuntime: getDefaultNetlifyBackgroundRuntime,
    log: (category) => console.warn(`KnowledgeExpiry background warning: ${category}`),
  });
}

export const config = {
  background: true,
  method: "POST",
  path: "/internal/slack-background",
};
