import { readFile, writeFile } from "node:fs/promises";

const baseUrlValue = process.env.APP_BASE_URL?.trim();
if (!baseUrlValue) {
  throw new Error("APP_BASE_URL is required to generate the HTTP deployment manifest.");
}

const baseUrl = new URL(baseUrlValue);
if (baseUrl.protocol !== "https:") {
  throw new Error("APP_BASE_URL must use HTTPS.");
}
baseUrl.pathname = baseUrl.pathname.replace(/\/$/u, "");
baseUrl.search = "";
baseUrl.hash = "";

const source = JSON.parse(await readFile("manifest.json", "utf8"));
const requestUrl = new URL("/slack/events", baseUrl).href;
source.settings.socket_mode_enabled = false;
source.settings.event_subscriptions.request_url = requestUrl;
source.settings.interactivity.request_url = requestUrl;

await writeFile("manifest.http.generated.json", `${JSON.stringify(source, null, 2)}\n`, "utf8");
console.log("Generated manifest.http.generated.json for HTTP event delivery.");
