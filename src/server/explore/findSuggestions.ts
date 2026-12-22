import { and, DrizzleQueryError, eq, isNotNull, ne, or, sql } from "drizzle-orm";
import type { Executor } from "../../db/client.ts";
import { sources, suggestions } from "../../db/schema.ts";
import { type SuggestionReason, suggestionReasons } from "../../shared/explore.ts";
import type { Fetch } from "../fetchers/http.ts";
import type { HostLookup } from "../fetchers/publicUrl.ts";
import type { Logger } from "../fetchers/run.ts";
import { httpUrl } from "../fetchers/url.ts";
import {
  type Candidate,
  hackerNewsCandidates,
  likedCandidates,
  randomCandidates,
  sameSite,
  siteOf,
} from "./candidates.ts";
import { findFeed } from "./findFeed.ts";

/** How many undecided suggestions of each kind Explore holds; a decision makes room for another. */
export const OPEN_PER_REASON = 5;
/** Sites visited per kind and run, to spread the work over runs. */
export const VISITS_PER_REASON = 5;
/**
 * No further site is visited once a run has looked for this long: the next
 * fetch waits for it, and a single site can take a minute or two to time out.
 */
const TIME_BUDGET_MS = 2 * 60_000;
/** Articles kept with a suggestion, to show what the site is like. */
const LATEST_COUNT = 3;
/** The longest source title the API accepts. */
const TITLE_LENGTH = 200;
/** A site without a usable feed may have been down, or get one later: look again after this. */
const recheckBefore = sql`now() - interval '7 days'`;

/** Refills Explore: visits candidate sites and stores those with a feed as suggestions. */
export async function findSuggestions(
  db: Executor,
  fetchFn: Fetch,
  log: Logger,
  lookup?: HostLookup,
): Promise<void> {
  let visited = 0;
  let added = 0;
  const deadline = Date.now() + TIME_BUDGET_MS;
  for (const reason of suggestionReasons) {
    const open = await db.$count(
      suggestions,
      and(eq(suggestions.status, "open"), eq(suggestions.reason, reason)),
    );
    let missing = OPEN_PER_REASON - open;
    if (missing <= 0) continue;
    try {
      const candidates = await unseen(db, await candidatesFor(db, fetchFn, reason, lookup));
      for (const candidate of candidates.slice(0, VISITS_PER_REASON)) {
        if (missing === 0 || Date.now() > deadline) break;
        visited += 1;
        if (!(await visit(db, fetchFn, candidate, lookup))) continue;
        added += 1;
        missing -= 1;
      }
    } catch (error) {
      // Drizzle puts the query's parameters, so what the owner reads, in its message.
      const cause = error instanceof DrizzleQueryError ? error.cause : error;
      log.error(`explore: looking for ${reason} suggestions failed:`, cause);
    }
  }
  if (visited > 0) log.info(`explore: ${visited} sites visited, ${added} suggestions added`);
}

function candidatesFor(
  db: Executor,
  fetchFn: Fetch,
  reason: SuggestionReason,
  lookup: HostLookup | undefined,
): Promise<Candidate[]> {
  switch (reason) {
    case "random":
      // A few spare, for picks that turn out to be known already.
      return randomCandidates(fetchFn, 2 * VISITS_PER_REASON, lookup);
    case "liked":
      return likedCandidates(db);
    case "hackernews":
      return hackerNewsCandidates(db);
  }
}

/** Leaves out sites already followed (or once followed), suggested or found unusable. */
async function unseen(db: Executor, candidates: Candidate[]): Promise<Candidate[]> {
  const followed = await db
    .select({ url: sources.url })
    .from(sources)
    .where(isNotNull(sources.url));
  const known = await db
    .select({ site: suggestions.site })
    .from(suggestions)
    .where(
      or(ne(suggestions.status, "unusable"), sql`${suggestions.checkedAt} > ${recheckBefore}`),
    );
  const followedSites = followed.flatMap(({ url }) => {
    const safe = httpUrl(url ?? undefined);
    return safe ? [siteOf(safe)] : [];
  });
  const knownSites = new Set(known.map(({ site }) => site));
  return candidates.filter(
    ({ site }) => !knownSites.has(site) && !followedSites.some((other) => sameSite(site, other)),
  );
}

/** Looks for a feed on the candidate's site and stores the outcome. Returns whether it is suggested. */
async function visit(
  db: Executor,
  fetchFn: Fetch,
  { site, url, reason, viaTitle }: Candidate,
  lookup: HostLookup | undefined,
): Promise<boolean> {
  const feed = await findFeed(fetchFn, url, lookup).catch(() => null);
  // Another host name can lead to a feed that is already known.
  const usable = feed !== null && !(await isKnownFeed(db, feed.url));
  const row = {
    status: usable ? ("open" as const) : ("unusable" as const),
    reason,
    viaTitle,
    title: storable(feed?.title ?? site).slice(0, TITLE_LENGTH),
    homeUrl: usable ? storable(feed.homeUrl) : null,
    feedUrl: usable ? feed.url : null,
    latest: usable
      ? feed.articles.slice(0, LATEST_COUNT).map((article) => ({
          title: storable(article.title),
          url: article.url && storable(article.url),
        }))
      : [],
    checkedAt: sql`now()`,
  };
  await db
    .insert(suggestions)
    .values({ site, ...row })
    .onConflictDoUpdate({
      target: suggestions.site,
      set: row,
      setWhere: sql`${suggestions.status} = 'unusable' and ${suggestions.checkedAt} < ${recheckBefore}`,
    });
  return usable;
}

/** Postgres refuses NUL characters, which a broken feed can contain. */
function storable(text: string): string {
  return text.replaceAll("\0", "");
}

async function isKnownFeed(db: Executor, feedUrl: string): Promise<boolean> {
  const inSources = await db.$count(sources, eq(sources.url, feedUrl));
  const inSuggestions = await db.$count(suggestions, eq(suggestions.feedUrl, feedUrl));
  return inSources + inSuggestions > 0;
}
