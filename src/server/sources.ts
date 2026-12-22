import { asc, desc, eq } from "drizzle-orm";
import { Hono } from "hono";
import type { Executor } from "../db/client.ts";
import { sources } from "../db/schema.ts";
import {
  type CreateSourceRequest,
  createSourceRequestSchema,
  type Source,
  type UpdateSourceRequest,
  updateSourceRequestSchema,
} from "../shared/sources.ts";
import { keepSource } from "./explore/follow.ts";

const sourceColumns = {
  id: sources.id,
  kind: sources.kind,
  title: sources.title,
  url: sources.url,
  enabled: sources.enabled,
  lastFetchedAt: sources.lastFetchedAt,
};

type SourceRow = {
  id: number;
  kind: "feed" | "hackernews";
  title: string;
  url: string | null;
  enabled: boolean;
  lastFetchedAt: Date | null;
};

function toSource(row: SourceRow): Source {
  return { ...row, lastFetchedAt: row.lastFetchedAt?.toISOString() ?? null };
}

function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  if ("code" in error && error.code === "23505") return true;
  if ("cause" in error && typeof error.cause === "object" && error.cause !== null) {
    return "code" in error.cause && error.cause.code === "23505";
  }
  return false;
}

/** Lists the sources the owner follows, enabled first, then alphabetically by title. */
export async function listSources(db: Executor): Promise<Source[]> {
  const rows = await db
    .select(sourceColumns)
    .from(sources)
    .where(eq(sources.followed, true))
    .orderBy(desc(sources.enabled), asc(sources.title), asc(sources.id));
  return rows.map(toSource);
}

/**
 * Creates a source, or follows the one Explore already made for that feed.
 * Returns "duplicate" when the owner follows the feed URL already.
 */
export async function createSource(
  db: Executor,
  request: CreateSourceRequest,
): Promise<Source | "duplicate"> {
  const [row] = await db
    .insert(sources)
    .values({
      kind: request.kind,
      title: request.title,
      url: request.kind === "feed" ? request.url : null,
    })
    .onConflictDoUpdate({
      target: sources.url,
      set: { followed: true, title: request.title },
      setWhere: eq(sources.followed, false),
    })
    .returning(sourceColumns);
  if (!row) return "duplicate";
  return toSource(row);
}

export type UpdateSourceResult =
  | { status: "ok"; source: Source }
  | { status: "not_found" }
  | { status: "invalid_url_for_kind" }
  | { status: "duplicate" };

/**
 * Updates a source's title, URL (feeds only) and/or enabled flag. Changing a
 * feed's URL clears its cached ETag and Last-Modified validators so the next
 * fetch does not send validators from the old URL.
 */
export async function updateSource(
  db: Executor,
  id: number,
  request: UpdateSourceRequest,
): Promise<UpdateSourceResult> {
  try {
    return await db.transaction(async (tx) => {
      const [existing] = await tx
        .select({ id: sources.id, kind: sources.kind, url: sources.url })
        .from(sources)
        .where(eq(sources.id, id))
        .for("update");
      if (!existing) return { status: "not_found" };
      if (request.url !== undefined && existing.kind !== "feed") {
        return { status: "invalid_url_for_kind" };
      }
      const urlChanged = request.url !== undefined && request.url !== existing.url;
      const [updated] = await tx
        .update(sources)
        .set({
          ...(request.title !== undefined && { title: request.title }),
          ...(request.url !== undefined && { url: request.url }),
          ...(request.enabled !== undefined && { enabled: request.enabled }),
          ...(urlChanged && { etag: null, lastModified: null }),
        })
        .where(eq(sources.id, id))
        .returning(sourceColumns);
      if (!updated) return { status: "not_found" };
      await keepSource(tx, id);
      return { status: "ok", source: toSource(updated) };
    });
  } catch (error) {
    if (isUniqueViolation(error)) return { status: "duplicate" };
    throw error;
  }
}

/** Source management API, mounted at /api behind the session guard. */
export function sourcesRoutes(db: Executor) {
  const app = new Hono();

  app.get("/sources", async (c) => c.json({ sources: await listSources(db) }));

  app.post("/sources", async (c) => {
    const body = createSourceRequestSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!body.success) return c.json({ error: "Invalid source" }, 400);
    const result = await createSource(db, body.data);
    if (result === "duplicate")
      return c.json({ error: "A source with that URL already exists" }, 409);
    return c.json({ source: result }, 201);
  });

  app.patch("/sources/:id", async (c) => {
    const rawId = c.req.param("id");
    if (!/^[1-9]\d*$/.test(rawId)) return c.json({ error: "Invalid source id" }, 400);
    const id = Number(rawId);
    if (!Number.isSafeInteger(id)) return c.json({ error: "Invalid source id" }, 400);
    const body = updateSourceRequestSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!body.success) return c.json({ error: "Invalid source update" }, 400);
    const result = await updateSource(db, id, body.data);
    switch (result.status) {
      case "not_found":
        return c.json({ error: "Unknown source" }, 404);
      case "invalid_url_for_kind":
        return c.json({ error: "Only feed sources have a URL" }, 400);
      case "duplicate":
        return c.json({ error: "A source with that URL already exists" }, 409);
      case "ok":
        return c.json({ source: result.source });
    }
  });

  return app;
}
