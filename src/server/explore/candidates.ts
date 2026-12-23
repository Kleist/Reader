import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { Executor } from "../../db/client.ts";
import { articles, feedbackEvents, sources } from "../../db/schema.ts";
import type { ExploreReason } from "../../shared/explore.ts";
import type { Fetch } from "../fetchers/http.ts";
import type { HostLookup } from "../fetchers/publicUrl.ts";
import { httpUrl } from "../fetchers/url.ts";
import { getPublicText } from "./findFeed.ts";

/** A site worth a look: `url` is the page to start from when looking for its feed. */
export type Candidate = {
  site: string;
  url: string;
  reason: ExploreReason;
  viaTitle: string | null;
  /** Overrides the feed's own title. */
  title?: string;
};

/** How many of the latest likes, and of the latest Hacker News stories, are looked at. */
const LIKED_LIMIT = 200;
const STORY_LIMIT = 2000;
/**
 * Matches the scheme and host of a link in HTML, for Postgres. Not of a link to a
 * user or community on Lemmy: every post there names who sent it, which says
 * nothing about the server they happen to use.
 */
const LINK_ORIGIN = `\\shref\\s*=\\s*["'](https?://[^/"'?#<>\\s]+)(?=[/"'?#])(?!/[uc]/[^/"']+["'])`;

/**
 * Kagi Small Web: some 47,000 feeds of personal sites, one URL per line, kept
 * by hand (MIT licence). The whole list is fetched, so nobody learns which
 * lines were picked.
 */
export const SMALL_WEB_URL =
  "https://raw.githubusercontent.com/kagisearch/smallweb/main/smallweb.txt";

/**
 * The communities known to the largest Lemmy server, its own and those of other
 * servers, by people active in the last month. Lemmy caps a page at 50.
 */
const LEMMY_LIST_URL =
  "https://lemmy.world/api/v3/community/list?type_=All&sort=TopMonth&show_nsfw=false&limit=50";
/**
 * Picks are made among the first 500, beyond which many communities are quiet.
 * Lemmy 1.0 ignores `page` here, so once lemmy.world runs it the picks come from the first 50.
 */
const LEMMY_PAGES = 10;

/** The feed of a Lemmy community. */
const LEMMY_FEED = /^https?:\/\/[^/]+\/feeds\/c\/[^/]+\.xml/;

const lemmyCommunities = z.object({
  communities: z.array(
    z.object({
      community: z.object({
        name: z.string(),
        title: z.string(),
        nsfw: z.boolean(),
        /** The community's page on its own server. */
        actor_id: z.url(),
      }),
    }),
  ),
});

/** Shared by countless authors, so the site as a whole says nothing about taste. */
const PLATFORMS = [
  "amazon.com",
  "archive.org",
  "archive.ph",
  "arxiv.org",
  "blogger.com",
  "bsky.app",
  "doi.org",
  "facebook.com",
  "feedburner.com",
  "github.com",
  "gitlab.com",
  "google.com",
  "instagram.com",
  "linkedin.com",
  "news.ycombinator.com",
  "reddit.com",
  "t.co",
  "twitter.com",
  "wikipedia.org",
  "x.com",
  "youtu.be",
  "youtube.com",
];

export function siteOf(url: string): string {
  return new URL(url).hostname.replace(/^www\./, "");
}

/** Whether one is the other or a subdomain of it, such as feeds.example.com and example.com. */
export function sameSite(a: string, b: string): boolean {
  return a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
}

function isPlatform(site: string): boolean {
  return PLATFORMS.some((platform) => site === platform || site.endsWith(`.${platform}`));
}

/** The latest rating of each article: +1, -1, or null when undone. */
function latestLabels(db: Executor) {
  return db
    .selectDistinctOn([feedbackEvents.articleId], {
      articleId: feedbackEvents.articleId,
      label: feedbackEvents.label,
      eventId: sql<number>`${feedbackEvents.id}`.as("latest_event_id"),
    })
    .from(feedbackEvents)
    .orderBy(feedbackEvents.articleId, desc(feedbackEvents.id))
    .as("latest");
}

/**
 * Sites that liked articles link to, those linked from most articles first.
 * Postgres picks the hosts out, so whole articles don't travel here on every
 * run. Only front pages are visited: opening the link itself could do
 * something, such as unsubscribe the owner from a newsletter.
 */
export async function likedCandidates(db: Executor): Promise<Candidate[]> {
  const latest = latestLabels(db);
  const liked = await db
    .select({
      title: articles.title,
      url: articles.url,
      feedUrl: sources.url,
      origins: sql<string[]>`array(
        select distinct lower(link[1])
        from regexp_matches(${articles.contentHtml}, ${LINK_ORIGIN}, 'gi') as link
      )`,
    })
    .from(latest)
    .innerJoin(articles, eq(articles.id, latest.articleId))
    .innerJoin(sources, eq(sources.id, articles.sourceId))
    .where(and(eq(latest.label, 1), isNotNull(articles.contentHtml)))
    .orderBy(desc(latest.eventId))
    .limit(LIKED_LIMIT);
  const found = new Map<string, Candidate & { articles: number }>();
  for (const article of liked) {
    const page = httpUrl(article.url ?? undefined);
    // A Lemmy post has the address of the article it links to, on a site worth a look.
    const lemmyFeed = LEMMY_FEED.test(article.feedUrl ?? "") ? article.feedUrl : null;
    const own = lemmyFeed ?? page;
    const origins =
      lemmyFeed && page ? [...article.origins, new URL(page).origin] : article.origins;
    const linked = new Map(
      origins.flatMap((origin) => {
        const url = httpUrl(`${origin}/`);
        return url ? [[siteOf(url), url] as const] : [];
      }),
    );
    for (const [site, url] of linked) {
      if (isPlatform(site) || (own && sameSite(site, siteOf(own)))) continue;
      const seen = found.get(site);
      if (seen) seen.articles += 1;
      else found.set(site, { site, url, reason: "liked", viaTitle: article.title, articles: 1 });
    }
  }
  return [...found.values()].sort((a, b) => b.articles - a.articles);
}

/**
 * Sites behind Hacker News stories: first those the owner liked stories from,
 * then those that turn up most. Sites with more dislikes than likes are left out.
 */
export async function hackerNewsCandidates(db: Executor): Promise<Candidate[]> {
  const latest = latestLabels(db);
  const stories = await db
    .select({ title: articles.title, url: articles.url, label: latest.label })
    .from(articles)
    .innerJoin(sources, eq(sources.id, articles.sourceId))
    .leftJoin(latest, eq(latest.articleId, articles.id))
    .where(eq(sources.kind, "hackernews"))
    .orderBy(desc(articles.id))
    .limit(STORY_LIMIT);
  const found = new Map<string, Candidate & { stories: number; rating: number }>();
  for (const story of stories) {
    const url = httpUrl(story.url ?? undefined);
    if (!url) continue;
    const site = siteOf(url);
    if (isPlatform(site)) continue;
    const seen = found.get(site) ?? {
      site,
      url,
      reason: "hackernews",
      viaTitle: story.title,
      stories: 0,
      rating: 0,
    };
    seen.stories += 1;
    seen.rating += story.label ?? 0;
    found.set(site, seen);
  }
  return [...found.values()]
    .filter((candidate) => candidate.rating >= 0)
    .sort((a, b) => b.rating - a.rating || b.stories - a.stories);
}

/** Personal sites picked blindly from a public directory. */
export async function randomCandidates(
  fetchFn: Fetch,
  count: number,
  lookup?: HostLookup,
): Promise<Candidate[]> {
  const list = await getPublicText(fetchFn, SMALL_WEB_URL, lookup);
  if (!list) throw new Error("the Small Web list could not be read");
  const feeds = list.text.split("\n");
  return Array.from({ length: count }, () => feeds[Math.floor(Math.random() * feeds.length)])
    .flatMap((line) => httpUrl(line) ?? [])
    .map((url): Candidate => ({ site: siteOf(url), url, reason: "random", viaTitle: null }))
    .filter(({ site }) => !isPlatform(site));
}

/** Busy Lemmy communities, picked blindly. */
export async function lemmyCandidates(
  fetchFn: Fetch,
  count: number,
  lookup?: HostLookup,
): Promise<Candidate[]> {
  const page = 1 + Math.floor(Math.random() * LEMMY_PAGES);
  const list = await getPublicText(fetchFn, `${LEMMY_LIST_URL}&page=${page}`, lookup);
  if (!list) throw new Error("the list of Lemmy communities could not be read");
  const { communities } = lemmyCommunities.parse(JSON.parse(list.text));
  return communities
    .flatMap(({ community: { name, title, nsfw, actor_id } }): Candidate[] => {
      const { protocol, host, origin, pathname } = new URL(actor_id);
      // Other software in the same network has other addresses, and no feed where Lemmy has it.
      if (nsfw || protocol !== "https:" || pathname !== `/c/${name}`) return [];
      return [
        {
          site: `${host}${pathname}`,
          // Without `sort`: its values differ between Lemmy versions, and the default suits.
          url: `${origin}/feeds/c/${name}.xml`,
          reason: "lemmy",
          viaTitle: null,
          title: `${title} (${host})`,
        },
      ];
    })
    .map((candidate) => ({ candidate, order: Math.random() }))
    .sort((a, b) => a.order - b.order)
    .slice(0, count)
    .map(({ candidate }) => candidate);
}
