import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { createDb, type Tx } from "../../db/client.ts";
import { inRollback } from "../../db/rollback.ts";
import { sources, suggestions } from "../../db/schema.ts";
import { exploreResponseSchema } from "../../shared/explore.ts";
import { createApp } from "../app.ts";
import { exploreRoutes } from "./explore.ts";

const url = process.env.DATABASE_URL;

describe.runIf(url)("Explore API", () => {
  const { db, sql } = createDb(url ?? "");
  afterAll(() => sql.end());

  async function suggest(tx: Tx, site: string, values: Partial<typeof suggestions.$inferInsert>) {
    const [row] = await tx
      .insert(suggestions)
      .values({
        site,
        status: "open",
        reason: "liked",
        title: `The ${site}`,
        feedUrl: `https://${site}/feed`,
        ...values,
      })
      .returning({ id: suggestions.id });
    if (!row) throw new Error("no suggestion");
    return row.id;
  }

  const listed = async (app: ReturnType<typeof exploreRoutes>) =>
    exploreResponseSchema
      .parse(await (await app.request("/explore")).json())
      .suggestions.map((suggestion) => suggestion.title);
  const post = (app: ReturnType<typeof exploreRoutes>, path: string) =>
    app.request(path, { method: "POST" });

  it("lists undecided suggestions, random ones first", async () => {
    await inRollback(db, async (tx) => {
      await tx.delete(suggestions);
      await suggest(tx, "a.example", { latest: [{ title: "Post", url: null }] });
      await suggest(tx, "b.example", { reason: "random" });
      await suggest(tx, "c.example", { status: "dismissed" });
      await suggest(tx, "d.example", { status: "unusable", feedUrl: null });
      expect(await listed(exploreRoutes(tx))).toEqual(["The b.example", "The a.example"]);
    });
  });

  it("follows a suggestion once, however often it is asked to", async () => {
    await inRollback(db, async (tx) => {
      const app = exploreRoutes(tx);
      const id = await suggest(tx, "a.example", {});
      expect((await post(app, `/explore/${id}/follow`)).status).toBe(204);
      expect((await post(app, `/explore/${id}/follow`)).status).toBe(204);
      expect(
        await tx.select().from(sources).where(eq(sources.url, "https://a.example/feed")),
      ).toMatchObject([{ kind: "feed", title: "The a.example", enabled: true }]);
      expect(await listed(app)).not.toContain("The a.example");
      // A late dismiss from another tab does not undo the follow.
      expect((await post(app, `/explore/${id}/dismiss`)).status).toBe(404);
    });
  });

  it("dismisses a suggestion without following it", async () => {
    await inRollback(db, async (tx) => {
      const app = exploreRoutes(tx);
      const id = await suggest(tx, "a.example", {});
      expect((await post(app, `/explore/${id}/dismiss`)).status).toBe(204);
      expect(await listed(app)).not.toContain("The a.example");
      expect(
        await tx.select().from(sources).where(eq(sources.url, "https://a.example/feed")),
      ).toEqual([]);
    });
  });

  it("refuses ids that are invalid, unknown or have no feed", async () => {
    await inRollback(db, async (tx) => {
      const app = exploreRoutes(tx);
      const id = await suggest(tx, "a.example", { status: "unusable", feedUrl: null });
      expect((await post(app, "/explore/abc/follow")).status).toBe(400);
      expect((await post(app, "/explore/999999999/follow")).status).toBe(404);
      expect((await post(app, `/explore/${id}/follow`)).status).toBe(404);
    });
  });

  it("is private", async () => {
    const app = createApp({
      auth: {
        githubClientId: "id",
        githubClientSecret: "secret",
        sessionSecret: "s".repeat(32),
        allowedGithubUserId: 1,
        secureCookies: true,
      },
      db,
    });
    expect((await app.request("/api/explore")).status).toBe(401);
    const follow = await app.request("/api/explore/1/follow", {
      method: "POST",
      // Past the CSRF guard, which refuses form-style posts before the session is checked.
      headers: { "sec-fetch-site": "same-origin" },
    });
    expect(follow.status).toBe(401);
  });
});
