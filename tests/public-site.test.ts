import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const SITE_URL = "https://knowledge-expiry.netlify.app/";
const SITE_ORIGIN = new URL(SITE_URL).origin;
const repositoryRoot = process.cwd();
const publicDirectory = path.join(repositoryRoot, "public");
const indexPath = path.join(publicDirectory, "index.html");
const stylesPath = path.join(publicDirectory, "styles.css");

function readText(filePath: string): string {
  return readFileSync(filePath, "utf8");
}

function attributesFrom(tag: string): Map<string, string> {
  const attributes = new Map<string, string>();
  const expression = /\b([a-z][\w:-]*)\s*=\s*(["'])(.*?)\2/giu;
  for (const match of tag.matchAll(expression)) {
    attributes.set(match[1].toLowerCase(), match[3]);
  }
  return attributes;
}

function tags(html: string, name: string): string[] {
  return [...html.matchAll(new RegExp(`<${name}\\b[^>]*>`, "giu"))].map(
    (match) => match[0],
  );
}

function decodedText(value: string): string {
  return value
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/giu, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/giu, " ")
    .replace(/<!--([\s\S]*?)-->/gu, " ")
    .replace(/<[^>]+>/gu, " ")
    .replace(/&nbsp;/giu, " ")
    .replace(/&amp;/giu, "&")
    .replace(/&quot;/giu, '"')
    .replace(/&#(?:39|x27);/giu, "'")
    .replace(/&mdash;/giu, "—")
    .replace(/&ndash;/giu, "–")
    .replace(/\s+/gu, " ")
    .trim();
}

function metaContent(html: string, key: string): string | undefined {
  for (const tag of tags(html, "meta")) {
    const attributes = attributesFrom(tag);
    if (attributes.get("property") === key || attributes.get("name") === key) {
      return attributes.get("content");
    }
  }
  return undefined;
}

function canonicalHref(html: string): string | undefined {
  for (const tag of tags(html, "link")) {
    const attributes = attributesFrom(tag);
    const relationships = (attributes.get("rel") ?? "").toLowerCase().split(/\s+/u);
    if (relationships.includes("canonical")) return attributes.get("href");
  }
  return undefined;
}

function localUrl(reference: string): URL | undefined {
  if (/^(?:data|javascript|mailto|tel):/iu.test(reference)) return undefined;
  const resolved = new URL(reference, SITE_URL);
  return resolved.origin === SITE_ORIGIN ? resolved : undefined;
}

function publicPathFor(url: URL): string {
  const decodedPath = decodeURIComponent(url.pathname);
  const relativePath = decodedPath.replace(/^\/+|\/+$/gu, "");
  const candidate = path.resolve(
    publicDirectory,
    relativePath.length === 0
      ? "index.html"
      : decodedPath.endsWith("/")
        ? path.join(relativePath, "index.html")
        : relativePath,
  );
  const relativeToPublic = path.relative(publicDirectory, candidate);
  assert.ok(
    relativeToPublic.length > 0
      && !relativeToPublic.startsWith(`..${path.sep}`)
      && relativeToPublic !== ".."
      && !path.isAbsolute(relativeToPublic),
    `Local URL escapes public/: ${url.href}`,
  );
  return candidate;
}

function linkedReferences(html: string): Array<{ attribute: string; value: string }> {
  const references: Array<{ attribute: string; value: string }> = [];
  const expression = /\b(href|src)\s*=\s*(["'])(.*?)\2/giu;
  for (const match of html.matchAll(expression)) {
    references.push({ attribute: match[1].toLowerCase(), value: match[3] });
  }
  return references;
}

function scriptElements(html: string): Array<{
  attributes: Map<string, string>;
  body: string;
}> {
  return [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/giu)].map(
    (match) => ({ attributes: attributesFrom(match[1]), body: match[2].trim() }),
  );
}

test("public positioning is honest and uses evidence-strength language", () => {
  const html = readText(indexPath);
  const text = decodedText(html);

  for (const required of [
    /open-source hackathon MVP/iu,
    /reference implementation/iu,
    /public site uses fictional (?:examples|data)/iu,
    /live Slack app.+private development sandbox/iu,
    /not a compliance/iu,
    /human (?:review|verification|judg(?:e)?ment).+(?:required|necessary|control)/iu,
    /evidence-strength signals/iu,
    /not (?:a |calibrated )?probabilit/iu,
    /no external AI model (?:is )?required/iu,
    /public-channel evidence.+transient/iu,
  ]) {
    assert.match(text, required);
  }

  assert.doesNotMatch(text, /calibrated answers/iu);
  assert.doesNotMatch(text, /\b(?:91|75|78|86|35|45)\s*%/u);
});

test("case study, synthetic demo, media, and privacy sections expose the required content", () => {
  const html = readText(indexPath);
  const text = decodedText(html);
  const ids = new Set(
    tags(html, "section")
      .map((tag) => attributesFrom(tag).get("id"))
      .filter((value): value is string => value !== undefined),
  );

  for (const id of ["how-it-works", "try-sample", "case-study", "watch-demo", "privacy"]) {
    assert.ok(ids.has(id), `Expected a <section id="${id}">`);
  }

  for (const required of [
    /Project case study/iu,
    /Dikshyant Thapa/u,
    /Product strategy/iu,
    /UX design/iu,
    /Slack integration/iu,
    /TypeScript implementation/iu,
    /Key engineering decisions/iu,
    /Challenges solved/iu,
    /Limitations/iu,
    /What (?:I|was) learned/iu,
    /Interactive synthetic demo/iu,
    /no Slack workspace or backend connection/iu,
    /Run sample check/iu,
    /Earlier guidance/iu,
    /Newer evidence/iu,
    /Reset/iu,
  ]) {
    assert.match(text, required);
  }

  assert.match(html, /aria-live\s*=\s*["'](?:polite|assertive)["']/iu);
  assert.doesNotMatch(html, /\bautoplay\b/iu);
});

test("calls to action are portfolio-safe and never offer a public Slack installation", () => {
  const html = readText(indexPath);
  const controls = [
    ...html.matchAll(/<(?:a|button)\b[^>]*>([\s\S]*?)<\/(?:a|button)>/giu),
  ].map((match) => decodedText(match[1]));
  const controlText = controls.join(" | ");

  assert.match(controlText, /View (?:the )?source/iu);
  assert.match(controlText, /Try (?:the )?sample/iu);
  assert.match(controlText, /Watch (?:the )?demo/iu);
  assert.match(controlText, /Read (?:the )?architecture/iu);
  assert.match(controlText, /Security/iu);
  assert.doesNotMatch(
    controlText,
    /\b(?:add to Slack|start free|sign up|signup|install now|install (?:the )?(?:Slack )?app|try free)\b/iu,
  );
  assert.doesNotMatch(
    html,
    /(?:slack\.com\/oauth|\/oauth(?:\/|["'#?])|add[-_]?to[-_]?slack)/iu,
  );
});

test("metadata has one canonical URL, complete social cards, and valid JSON-LD", () => {
  const html = readText(indexPath);
  const canonicalLinks = tags(html, "link").filter((tag) =>
    (attributesFrom(tag).get("rel") ?? "").toLowerCase().split(/\s+/u).includes("canonical")
  );
  assert.equal(canonicalLinks.length, 1);
  assert.equal(canonicalHref(html), SITE_URL);

  for (const key of ["og:title", "og:description", "og:type", "og:url", "og:image", "og:image:alt"]) {
    assert.ok(metaContent(html, key), `Missing ${key} metadata`);
  }
  assert.equal(metaContent(html, "og:url"), SITE_URL);
  assert.equal(metaContent(html, "og:image:width"), "1200");
  assert.equal(metaContent(html, "og:image:height"), "630");
  assert.equal(metaContent(html, "twitter:card"), "summary_large_image");
  for (const key of ["twitter:title", "twitter:description", "twitter:image", "twitter:image:alt"]) {
    assert.ok(metaContent(html, key), `Missing ${key} metadata`);
  }
  assert.equal(metaContent(html, "twitter:image"), metaContent(html, "og:image"));

  const jsonLdScripts = scriptElements(html).filter(
    ({ attributes }) => attributes.get("type")?.toLowerCase() === "application/ld+json",
  );
  assert.equal(jsonLdScripts.length, 1, "Expected exactly one JSON-LD block");
  const jsonLd = JSON.parse(jsonLdScripts[0].body) as Record<string, unknown>;
  assert.equal(jsonLd["@context"], "https://schema.org");
  assert.ok(
    jsonLd["@type"] === "SoftwareSourceCode" || jsonLd["@type"] === "CreativeWork",
    "JSON-LD must describe source code or a creative work",
  );
  assert.equal(jsonLd.url, SITE_URL);
  assert.match(String(jsonLd.codeRepository ?? ""), /^https:\/\/github\.com\//u);
});

test("the social preview is one local 1200 by 630 PNG", () => {
  const html = readText(indexPath);
  const imageTags = tags(html, "meta").filter((tag) =>
    attributesFrom(tag).get("property") === "og:image"
  );
  assert.equal(imageTags.length, 1, "Expected exactly one og:image");

  const imageReference = metaContent(html, "og:image");
  assert.ok(imageReference, "Missing og:image");
  const imageUrl = localUrl(imageReference);
  assert.ok(imageUrl, "og:image must be served from the static project site");
  const imagePath = publicPathFor(imageUrl);
  assert.equal(path.extname(imagePath).toLowerCase(), ".png");
  const image = readFileSync(imagePath);
  assert.ok(image.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])));
  assert.equal(image.readUInt32BE(16), 1200);
  assert.equal(image.readUInt32BE(20), 630);
});

test("all local assets and fragment links resolve without duplicate IDs", () => {
  const html = readText(indexPath);
  const idValues = [...html.matchAll(/\bid\s*=\s*(["'])(.*?)\1/giu)].map(
    (match) => match[2],
  );
  assert.equal(new Set(idValues).size, idValues.length, "HTML IDs must be unique");
  const ids = new Set(idValues);

  for (const { attribute, value } of linkedReferences(html)) {
    assert.doesNotMatch(value, /^javascript:/iu, `${attribute} must not execute JavaScript`);
    const resolved = localUrl(value);
    if (!resolved) continue;

    if (resolved.hash) {
      const fragment = decodeURIComponent(resolved.hash.slice(1));
      assert.ok(ids.has(fragment), `Unresolved fragment in ${value}`);
    }

    if (value.startsWith("#")) continue;
    const targetPath = publicPathFor(resolved);
    assert.ok(existsSync(targetPath), `Missing local ${attribute} target: ${value}`);
    assert.ok(statSync(targetPath).isFile(), `Local ${attribute} is not a file: ${value}`);
  }
});

test("the static demo uses exactly one local module and no network APIs", () => {
  const html = readText(indexPath);
  const sourceScripts = scriptElements(html).filter(({ attributes }) => attributes.has("src"));
  assert.equal(sourceScripts.length, 1, "Expected exactly one script with a src attribute");
  const script = sourceScripts[0];
  assert.equal(script.attributes.get("type")?.toLowerCase(), "module");

  const source = script.attributes.get("src");
  assert.ok(source);
  const scriptUrl = localUrl(source);
  assert.ok(scriptUrl, "The interactive demo module must be local");
  const scriptPath = publicPathFor(scriptUrl);
  const scriptText = readText(scriptPath);

  assert.doesNotMatch(
    scriptText,
    /\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon)\b|\baxios\b|\/slack\/events|\/internal\/slack-background|\/\.netlify\/functions/iu,
  );
  const executableInlineScripts = scriptElements(html).filter(({ attributes }) =>
    !attributes.has("src")
      && attributes.get("type")?.toLowerCase() !== "application/ld+json"
  );
  assert.equal(executableInlineScripts.length, 0, "Executable JavaScript must stay in the local module");
});

test("focus styles, reduced motion, robots, and sitemap are present", () => {
  const css = readText(stylesPath);
  assert.match(css, /:focus-visible\b/u);
  assert.match(css, /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/u);

  const robots = readText(path.join(publicDirectory, "robots.txt"));
  assert.match(robots, /^User-agent:\s*\*\s*$/imu);
  assert.match(robots, /^Allow:\s*\/\s*$/imu);
  assert.doesNotMatch(robots, /^Disallow:/imu);
  const sitemapDirectives = [...robots.matchAll(/^Sitemap:\s*(\S+)\s*$/gimu)];
  assert.equal(sitemapDirectives.length, 1);
  assert.equal(sitemapDirectives[0][1], `${SITE_URL}sitemap.xml`);

  const sitemap = readText(path.join(publicDirectory, "sitemap.xml"));
  assert.match(sitemap, /<urlset\s+xmlns=["']http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9["']>/u);
  const locations = [...sitemap.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/gu)].map(
    (match) => match[1],
  );
  assert.deepEqual(locations, [SITE_URL]);
});
