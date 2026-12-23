import { Hono } from "hono";
import { z } from "zod";

/**
 * Set on the preview app by .github/workflows/preview.yml while it switches to
 * another PR: from just before the staging database is reset until the new
 * version replaces this one. The old code must not touch the reset database,
 * whose schema may not match it, so the server answers with this page instead.
 */
export type Deploying = { pr: number | undefined; title: string; runUrl: string | undefined };

const deployingEnvSchema = z.object({
  PREVIEW_DEPLOYING: z
    .string()
    .regex(/^[1-9]\d*$/)
    .transform(Number)
    .optional()
    .catch(undefined),
  PREVIEW_DEPLOYING_TITLE: z.string().trim().default("").catch(""),
  PREVIEW_DEPLOY_RUN_URL: z
    .url({ protocol: /^https$/, hostname: /^github\.com$/ })
    .optional()
    .catch(undefined),
});

/**
 * The preview being deployed, or undefined when PREVIEW_DEPLOYING is unset (always,
 * outside previews). Details that fail to parse are left out rather than thrown:
 * a crash here would replace the page with an outage.
 */
export function deployingFromEnv(env: Record<string, string | undefined>): Deploying | undefined {
  if (!env.PREVIEW_DEPLOYING) return undefined;
  const parsed = deployingEnvSchema.parse(env);
  return {
    pr: parsed.PREVIEW_DEPLOYING,
    title: parsed.PREVIEW_DEPLOYING_TITLE,
    runUrl: parsed.PREVIEW_DEPLOY_RUN_URL,
  };
}

/** Header on every refused API response, so an already open page knows to reload. */
export const DEPLOYING_HEADER = "x-preview-deploying";

const RELOAD_SECONDS = 10;

function escapeHtml(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char,
  );
}

export function deployingPage({ pr, title, runUrl }: Deploying): string {
  const what = [pr === undefined ? "" : `PR #${pr}`, escapeHtml(title)].filter(Boolean).join(": ");
  const run = runUrl
    ? ` If it takes more than a few minutes, <a href="${escapeHtml(runUrl)}">check the deploy</a>.`
    : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="${RELOAD_SECONDS}">
<title>Deploying new preview</title>
<style>
body { font-family: system-ui, sans-serif; max-width: 32rem; margin: 20vh auto; padding: 0 1rem; line-height: 1.5; }
@media (prefers-color-scheme: dark) { body { background: #111; color: #eee; } a { color: #8ab4f8; } }
</style>
</head>
<body>
<h1>Deploying new preview</h1>
${what ? `<p>${what}</p>\n` : ""}<p>The data is being reset and the new version is starting. This page reloads by itself every ${RELOAD_SECONDS} seconds.${run}</p>
</body>
</html>
`;
}

/** Serves only the deploying page: no database, no sign-in, no scheduled jobs. */
export function createDeployingApp(deploying: Deploying) {
  const app = new Hono();
  // Fly's health check must pass while the page is up; the workflow's smoke test
  // tells this apart from the new version by the `deploying` field.
  app.get("/api/health", (c) => c.json({ ok: true, deploying: true }));
  app.all("/api/*", (c) => {
    c.header(DEPLOYING_HEADER, "1");
    c.header("retry-after", String(RELOAD_SECONDS));
    return c.json({ error: "Deploying a new preview" }, 503);
  });
  app.all("/*", (c) => {
    c.header("retry-after", String(RELOAD_SECONDS));
    c.header("cache-control", "no-store");
    return c.html(deployingPage(deploying), 503);
  });
  return app;
}
