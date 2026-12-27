import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type { Executor } from "../db/client.ts";
import { createDb } from "../db/client.ts";
import { inRollback } from "../db/rollback.ts";
import { logsResponseSchema } from "../shared/logs.ts";
import { qualitySchema } from "../shared/quality.ts";
import { createApp } from "./app.ts";
import type { AuthConfig } from "./env.ts";
import { createLogBuffer } from "./logBuffer.ts";
import { startSession } from "./session.ts";

const auth: AuthConfig = {
  githubClientId: "test-client-id",
  githubClientSecret: "test-client-secret",
  sessionSecret: "s".repeat(32),
  allowedGithubUserId: 583231,
  secureCookies: true,
};

/** A valid session cookie for the allowed account, made the way the login callback makes one. */
async function sessionCookie(): Promise<string> {
  const res = await new Hono()
    .get("/", async (c) => {
      await startSession(
        c,
        { id: auth.allowedGithubUserId, login: "owner" },
        { secret: auth.sessionSecret, secure: true },
      );
      return c.body(null);
    })
    .request("/");
  return res.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
}

describe("app", () => {
  it("reports health", async () => {
    const res = await createApp({ auth }).request("/api/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("keeps unknown API routes private", async () => {
    const res = await createApp({ auth }).request("/api/does-not-exist");
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Not signed in" });
  });

  it("does not guard the web app", async () => {
    const res = await createApp({ auth }).request("/");
    expect(res.status).toBe(404);
  });

  it("serves the recent log lines only when signed in", async () => {
    const quiet = { info: () => {}, warn: () => {}, error: () => {} };
    const logs = createLogBuffer(quiet);
    logs.log.info("rank: 3 likes and 1 dislikes with embeddings; need 5 of each");
    const app = createApp({ auth, logs });

    expect((await app.request("/api/logs")).status).toBe(401);
    const res = await app.request("/api/logs", { headers: { cookie: await sessionCookie() } });
    expect(res.status).toBe(200);
    const body = logsResponseSchema.parse(await res.json());
    expect(body.entries.map((e) => e.message)).toEqual([
      "rank: 3 likes and 1 dislikes with embeddings; need 5 of each",
    ]);
  });

  it.runIf(process.env.DATABASE_URL)("serves the match quality only when signed in", async () => {
    const { db, sql } = createDb(process.env.DATABASE_URL ?? "");
    try {
      await inRollback(db, async (tx) => {
        const app = createApp({ auth, db: tx });
        expect((await app.request("/api/quality")).status).toBe(401);
        const res = await app.request("/api/quality", {
          headers: { cookie: await sessionCookie() },
        });
        expect(res.status).toBe(200);
        qualitySchema.parse(await res.json());
      });
    } finally {
      await sql.end();
    }
  });

  it("logs a failing API request so the Logs view shows it", async () => {
    const quiet = { info: () => {}, warn: () => {}, error: () => {} };
    const logs = createLogBuffer(quiet);
    // A database that fails every query, as when Neon is unreachable.
    const failing = new Proxy(
      {},
      {
        get: () => () => {
          throw new Error("boom");
        },
      },
    ) as Executor;
    const app = createApp({ auth, logs, db: failing });
    const res = await app.request("/api/queue", { headers: { cookie: await sessionCookie() } });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Internal error" });
    expect(logs.entries()[0]?.message).toContain("GET /api/queue failed: Error: boom");
  });
});
