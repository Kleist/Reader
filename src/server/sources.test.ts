import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { createDb } from "../db/client.ts";
import { inRollback } from "../db/rollback.ts";
import { sources } from "../db/schema.ts";
import { sourceResponseSchema, sourcesResponseSchema } from "../shared/sources.ts";
import { createApp } from "./app.ts";
import type { AuthConfig } from "./env.ts";
import { createSource, listSources, sourcesRoutes, updateSource } from "./sources.ts";

const url = process.env.DATABASE_URL;

const auth: AuthConfig = {
  githubClientId: "test-client-id",
  githubClientSecret: "test-client-secret",
  sessionSecret: "s".repeat(32),
  allowedGithubUserId: 583231,
  secureCookies: true,
};

describe.runIf(url)("sources", () => {
  const { db, sql } = createDb(url ?? "");
  afterAll(() => sql.end());

  it("lists sources enabled first, then by title", async () => {
    await inRollback(db, async (tx) => {
      await tx.insert(sources).values([
        { kind: "feed", title: "Zed", url: "https://example.com/zed", enabled: true },
        { kind: "feed", title: "Alpha", url: "https://example.com/alpha", enabled: false },
        { kind: "hackernews", title: "Beta", enabled: true },
      ]);
      const rows = await listSources(tx);
      const titles = rows.map((r) => r.title);
      expect(titles.indexOf("Beta")).toBeLessThan(titles.indexOf("Zed"));
      expect(titles.indexOf("Zed")).toBeLessThan(titles.indexOf("Alpha"));
    });
  });

  it("creates a feed source and rejects duplicate URLs", async () => {
    await inRollback(db, async (tx) => {
      const first = await createSource(tx, {
        kind: "feed",
        title: "First",
        url: "https://example.com/unique-feed",
      });
      expect(first).not.toBe("duplicate");
      const second = await createSource(tx, {
        kind: "feed",
        title: "Second",
        url: "https://example.com/unique-feed",
      });
      expect(second).toBe("duplicate");
    });
  });

  it("clears ETag and Last-Modified when a feed URL changes", async () => {
    await inRollback(db, async (tx) => {
      const [created] = await tx
        .insert(sources)
        .values({
          kind: "feed",
          title: "Lore",
          url: "https://lore.example.org/list/?q=s:old&x=A",
          etag: '"v1"',
          lastModified: "Sun, 20 Dec 2026 12:00:00 GMT",
        })
        .returning({ id: sources.id });
      if (!created) throw new Error("no source");

      const res = await updateSource(tx, created.id, {
        title: "Lore Updated",
        url: "https://lore.example.org/list/?q=s:new&x=A",
      });
      expect(res.status).toBe("ok");
      const [row] = await tx.select().from(sources).where(eq(sources.id, created.id));
      expect(row).toMatchObject({
        title: "Lore Updated",
        url: "https://lore.example.org/list/?q=s:new&x=A",
        etag: null,
        lastModified: null,
      });
    });
  });

  it("preserves ETag and Last-Modified when title, enabled, or unchanged URL is updated", async () => {
    await inRollback(db, async (tx) => {
      const urlValue = "https://lore.example.org/list/?q=s:keep&x=A";
      const [created] = await tx
        .insert(sources)
        .values({
          kind: "feed",
          title: "Lore Keep",
          url: urlValue,
          etag: '"v2"',
          lastModified: "Sun, 20 Dec 2026 12:00:00 GMT",
        })
        .returning({ id: sources.id });
      if (!created) throw new Error("no source");

      expect(
        (await updateSource(tx, created.id, { title: "Lore Renamed", enabled: false })).status,
      ).toBe("ok");
      expect((await updateSource(tx, created.id, { url: urlValue })).status).toBe("ok");

      const [row] = await tx.select().from(sources).where(eq(sources.id, created.id));
      expect(row).toMatchObject({
        title: "Lore Renamed",
        enabled: false,
        url: urlValue,
        etag: '"v2"',
        lastModified: "Sun, 20 Dec 2026 12:00:00 GMT",
      });
    });
  });

  it("refuses setting a URL on a hackernews source", async () => {
    await inRollback(db, async (tx) => {
      const [hn] = await tx
        .insert(sources)
        .values({ kind: "hackernews", title: "HN" })
        .returning({ id: sources.id });
      if (!hn) throw new Error("no source");
      const res = await updateSource(tx, hn.id, { url: "https://example.com/feed" });
      expect(res).toEqual({ status: "invalid_url_for_kind" });
    });
  });

  it("handles list, create, update, conflict and validation via HTTP routes", async () => {
    await inRollback(db, async (tx) => {
      const app = sourcesRoutes(tx);

      const createdFirstRes = await app.request("/sources", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "feed",
          title: "First Feed",
          url: "https://example.com/route-first",
        }),
      });
      expect(createdFirstRes.status).toBe(201);
      const createdFirst = sourceResponseSchema.parse(await createdFirstRes.json()).source;

      const createdSecondRes = await app.request("/sources", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "feed",
          title: "Second Feed",
          url: "https://example.com/route-second",
        }),
      });
      expect(createdSecondRes.status).toBe(201);
      const createdSecond = sourceResponseSchema.parse(await createdSecondRes.json()).source;

      const dupCreate = await app.request("/sources", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "feed",
          title: "Duplicate Feed",
          url: "https://example.com/route-first",
        }),
      });
      expect(dupCreate.status).toBe(409);

      const createdHnRes = await app.request("/sources", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "hackernews", title: "Route HN" }),
      });
      expect(createdHnRes.status).toBe(201);
      const createdHn = sourceResponseSchema.parse(await createdHnRes.json()).source;

      const listRes = await app.request("/sources");
      expect(listRes.status).toBe(200);
      const listed = sourcesResponseSchema.parse(await listRes.json()).sources;
      expect(listed.some((s) => s.id === createdFirst.id)).toBe(true);
      expect(listed.some((s) => s.id === createdHn.id)).toBe(true);

      const updatedRes = await app.request(`/sources/${createdFirst.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "First Feed Updated", enabled: false }),
      });
      expect(updatedRes.status).toBe(200);
      const updated = sourceResponseSchema.parse(await updatedRes.json()).source;
      expect(updated).toMatchObject({
        id: createdFirst.id,
        title: "First Feed Updated",
        enabled: false,
      });

      const hnUrlRes = await app.request(`/sources/${createdHn.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: "https://example.com/nope" }),
      });
      expect(hnUrlRes.status).toBe(400);

      const badId = await app.request("/sources/abc", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "Nope" }),
      });
      expect(badId.status).toBe(400);

      const hugeId = await app.request("/sources/99999999999999999999999", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "Nope" }),
      });
      expect(hugeId.status).toBe(400);

      const badBody = await app.request("/sources", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "feed", title: "Bad", url: "javascript:alert(1)" }),
      });
      expect(badBody.status).toBe(400);

      const longUrl = await app.request("/sources", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "feed",
          title: "Too long",
          url: `https://example.com/${"a".repeat(2048)}`,
        }),
      });
      expect(longUrl.status).toBe(400);

      const missing = await app.request("/sources/999999999", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: false }),
      });
      expect(missing.status).toBe(404);

      const dupUpdate = await app.request(`/sources/${createdSecond.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: "https://example.com/route-first" }),
      });
      expect(dupUpdate.status).toBe(409);
    });
  });

  it("keeps sources routes private", async () => {
    const app = createApp({ auth, db });

    const listRes = await app.request("/api/sources");
    expect(listRes.status).toBe(401);
    expect(await listRes.json()).toEqual({ error: "Not signed in" });

    const createRes = await app.request("/api/sources", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "hackernews", title: "HN" }),
    });
    expect(createRes.status).toBe(401);
    expect(await createRes.json()).toEqual({ error: "Not signed in" });

    const updateRes = await app.request("/api/sources/1", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });
    expect(updateRes.status).toBe(401);
    expect(await updateRes.json()).toEqual({ error: "Not signed in" });
  });
});
