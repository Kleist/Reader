import { and, DrizzleQueryError, eq, exists, gt, isNotNull, or, sql } from "drizzle-orm";
import type { Executor } from "../../db/client.ts";
import { articles, exploredSites, sources } from "../../db/schema.ts";
import { type ExploreReason, exploreReasons } from "../../shared/explore.ts";
import type { Fetch } from "../fetchers/http.ts";
import type { HostLookup } from "../fetchers/publicUrl.ts";
import { type Logger, withLinkedContent } from "../fetchers/run.ts";
import { type FetchedArticle, storeArticles } from "../fetchers/store.ts";
import { httpUrl } from "../fetchers/url.ts";
import { isUnrated } from "../queue.ts";
import {
  type Candidate,
  hackerNewsCandidates,
  lemmyCandidates,
  likedCandidates,
  randomCandidates,
  sameSite,
  siteOf,
} from "./candidates.ts";
import { type FoundFeed, feedAt, findFeed } from "./findFeed.ts";

/** How many sites of each kind have unrated posts in Explore; rating them all makes room for another. */
export const SITES_PER_REASON = 5;
/** Posts shown of each site: enough for a second chance, too few to crowd out other sites. */
export const POSTS_PER_SITE = 3;
/** Sites visited per kind and run, to spread the work over runs. */
export const VISITS_PER_REASON = 5;
/**
 * No further site is visited once a run has looked for this long: the next
 * fetch waits for it, and a single site can take a minute or two to time out.
 */
const TIME_BUDGET_MS = 2 * 60_000;
/** The longest source title the API accepts. */
const TITLE_LENGTH = 200;
/** A site without a usable feed may have been down, or get one later: look again after this. */
const recheckBefore = sql`now() - interval '7 days'`;

/** Refills Explore: visits candidate sites and stores the newest posts of those with a feed. */
export async function findSites(
  db: Executor,
  fetchFn: Fetch,
  log: Logger,
  lookup?: HostLookup,
): Promise<void> {
  let visited = 0;
  let added = 0;
  const deadline = Date.now() + TIME_BUDGET_MS;
  for (const reason of exploreReasons) {
    let missing = SITES_PER_REASON - (await countOpen(db, reason));
    if (missing <= 0) continue;
    try {
      const candidates = await unseen(db, await candidatesFor(db, fetchFn, reason, lookup));
      for (const candidate of candidates.slice(0, VISITS_PER_REASON)) {
        if (missing === 0 || Date.now() > deadline) break;
        visited += 1;
        if (!(await visit(db, fetchFn, log, candidate, lookup))) continue;
        added += 1;
        missing -= 1;
      }
    } catch (error) {
      log.error(`explore: looking for ${reason} sites failed:`, loggable(error));
    }
  }
  if (visited > 0) log.info(`explore: ${visited} sites visited, ${added} added`);
}

/** Drizzle puts the query's parameters, so what the owner reads, in its message. */
function loggable(error: unknown): unknown {
  return error instanceof DrizzleQueryError ? error.cause : error;
}

/** Sites the owner does not follow and has not rated every post of. */
function countOpen(db: Executor, reason: ExploreReason): Promise<number> {
  const undecided = db
    .select({ id: articles.id })
    .from(articles)
    .innerJoin(sources, eq(sources.id, articles.sourceId))
    .where(and(eq(sources.id, exploredSites.sourceId), eq(sources.followed, false), isUnrated));
  return db.$count(exploredSites, and(eq(exploredSites.reason, reason), exists(undecided)));
}

function candidatesFor(
  db: Executor,
  fetchFn: Fetch,
  reason: ExploreReason,
  lookup: HostLookup | undefined,
): Promise<Candidate[]> {
  switch (reason) {
    case "random":
      // A few spare, for picks that turn out to be known already.
      return randomCandidates(fetchFn, 2 * VISITS_PER_REASON, lookup);
    case "lemmy":
      return lemmyCandidates(fetchFn, 2 * VISITS_PER_REASON, lookup);
    case "liked":
      return likedCandidates(db);
    case "hackernews":
      return hackerNewsCandidates(db);
  }
}

/** One candidate per site, without those already followed, explored or found unusable. */
async function unseen(db: Executor, candidates: Candidate[]): Promise<Candidate[]> {
  const known = await db.select({ url: sources.url }).from(sources).where(isNotNull(sources.url));
  const explored = await db
    .select({ site: exploredSites.site })
    .from(exploredSites)
    .where(or(isNotNull(exploredSites.sourceId), gt(exploredSites.checkedAt, recheckBefore)));
  const sourceSites = known.flatMap(({ url }) => {
    const safe = httpUrl(url ?? undefined);
    return safe ? [siteOf(safe)] : [];
  });
  const exploredNames = new Set(explored.map(({ site }) => site));
  return candidates.filter(({ site }) => {
    if (exploredNames.has(site) || sourceSites.some((other) => sameSite(site, other))) return false;
    // The directory can list several feeds of one site.
    exploredNames.add(site);
    return true;
  });
}

/** Looks for a feed on the candidate's site and stores the outcome. Returns whether it has one. */
async function visit(
  db: Executor,
  fetchFn: Fetch,
  log: Logger,
  { site, url, reason, viaTitle, title }: Candidate,
  lookup: HostLookup | undefined,
): Promise<boolean> {
  // A Lemmy server's front page has a feed too, but of all its communities.
  const find = reason === "lemmy" ? feedAt : findFeed;
  const found = await find(fetchFn, url, lookup).catch(() => null);
  const feed = found && { ...found, title: title ?? found.title };
  const posts = feed
    ? (
        await withLinkedContent(
          fetchFn,
          feed.articles.slice(0, POSTS_PER_SITE),
          new Set<string>(),
          lookup,
        )
      ).articles
    : [];
  const record = async (tx: Executor, sourceId: number | null) => {
    const row = { reason, viaTitle, sourceId, checkedAt: sql`now()` };
    await tx
      .insert(exploredSites)
      .values({ site, ...row })
      .onConflictDoUpdate({ target: exploredSites.site, set: row });
    return sourceId !== null;
  };
  if (!feed) return record(db, null);
  try {
    return await db.transaction(async (tx) =>
      record(tx, await addTrialSource(tx, site, feed, posts)),
    );
  } catch (error) {
    // Recorded as unusable, or every run would stumble over this site first.
    log.error("explore: a site could not be stored:", loggable(error));
    return record(db, null);
  }
}

/**
 * Stores the feed as a source the owner does not follow, with these posts.
 * Returns its id, or null when another host name has led to a known feed.
 */
async function addTrialSource(
  db: Executor,
  site: string,
  feed: FoundFeed,
  posts: FetchedArticle[],
): Promise<number | null> {
  // Postgres refuses NUL characters, which a broken feed can contain.
  const title = (feed.title ?? site).replaceAll("\0", "").slice(0, TITLE_LENGTH);
  const [source] = await db
    .insert(sources)
    .values({ kind: "feed", title, url: feed.url, followed: false })
    .onConflictDoNothing({ target: sources.url })
    .returning({ id: sources.id });
  if (!source) return null;
  await storeArticles(db, source.id, posts);
  return source.id;
}
