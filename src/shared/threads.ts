import type { Gesture } from "./feedback.ts";
import type { ArticleCard } from "./reader.ts";

/** Whether a subject starts a patch/RFC email (not a reply such as `Re: [PATCH ...]`). */
export function isPatchSubject(title: string): boolean {
  return /^\[[^\]]*\b(?:PATCH|RFC)(?:v\d+)?\b[^\]]*\]/i.test(title.trim());
}

/**
 * Which posting of a patch a subject belongs to: its version, and whether it is
 * an RFC. `Re: [RFC PATCH v2 1/3]` and `[RFCv2 PATCH 0/3]` are the same one.
 */
function patchRevision(title: string): string {
  const tag = /^\[[^\]]*\]/.exec(cleanThreadTitle(title))?.[0] ?? "";
  const version = /(?:\b|PATCH|RFC)v(\d+)\b/i.exec(tag)?.[1] ?? "1";
  return `${/\bRFC/i.test(tag) ? "rfc " : ""}v${version}`;
}

/** The number of patches in the series, from a subject such as `[PATCH 2/5]`. */
function seriesLength(title: string): number | null {
  const total = /^\[[^\]]*\b\d+\/(\d+)\b/.exec(title.trim())?.[1];
  return total === undefined ? null : Number(total);
}

/**
 * Whether a patch email shares its parent's card: a numbered patch (`2/5`, not
 * the cover letter `0/5`) sent in reply to its cover letter or an earlier patch
 * of the same series and version. A parent that was never fetched is taken to
 * be the cover letter. Any other patch, such as a new version sent in reply to
 * the last one, starts its own card.
 */
export function joinsSeries(
  patch: Pick<ThreadLink, "title">,
  parent: Pick<ThreadLink, "title"> | undefined,
): boolean {
  if (!isNumberedPatch(patch.title)) return false;
  if (!parent) return true;
  const parentLength = seriesLength(parent.title);
  return (
    isPatchSubject(parent.title) &&
    patchRevision(parent.title) === patchRevision(patch.title) &&
    (parentLength === null || parentLength === seriesLength(patch.title))
  );
}

/** Whether a subject is a patch within a series, such as `[PATCH 2/5]`; not the cover letter. */
export function isNumberedPatch(title: string): boolean {
  return isPatchSubject(title) && /^\[[^\]]*\b0*[1-9]\d*\/\d+[^\]]*\]/.test(title.trim());
}

/** Strips leading reply/forward prefixes (`Re:`, `Aw:`, `Fwd:`, etc.) from a thread title. */
export function cleanThreadTitle(title: string): string {
  const trimmed = title.trim();
  return trimmed.replace(/^(?:(?:re|aw|fwd?)\s*:\s*)+/i, "") || trimmed;
}

export type ThreadCandidate = {
  id: number;
  sourceId: number;
  externalId: string;
  inReplyTo: string | null;
  title: string;
  sourceTitle: string;
  author: string | null;
  url: string | null;
  publishedAt: Date | null;
  fetchedAt: Date;
  rating: Gesture | null;
  score: number | null;
  contentHtml: string | null;
  read: boolean;
};

type ThreadLink = Pick<ThreadCandidate, "externalId" | "inReplyTo" | "title">;

/**
 * Computes the grouping key for a mailing-list message within its source.
 * Walks `inReplyTo` back to the root message or to the patch that starts the
 * card, so a patch series is one card with its cover letter and all replies,
 * and a new version of it is another (see joinsSeries).
 */
export function groupKeyFor(
  article: ThreadLink,
  byExternalId: ReadonlyMap<string, ThreadLink>,
): string {
  const visited = new Set<string>([article.externalId]);
  let cur = article;
  while (cur.inReplyTo) {
    const parent = byExternalId.get(cur.inReplyTo);
    if (isPatchSubject(cur.title) && !joinsSeries(cur, parent)) return cur.externalId;
    // Group siblings that point at the same un-fetched parent message, unless they
    // are different versions of a patch that were all sent in reply to it.
    if (!parent) return `${cur.inReplyTo} ${patchRevision(cur.title)}`;
    if (visited.has(parent.externalId)) return [...visited].sort()[0] ?? cur.externalId;
    visited.add(parent.externalId);
    cur = parent;
  }
  return cur.externalId;
}

function messageTime(article: ThreadCandidate): number {
  return (article.publishedAt ?? article.fetchedAt).getTime();
}

/**
 * Groups `rankedUnrated` and related `threadMembers` into queue cards while
 * preserving the rank order of the highest-ranked unrated member in each group.
 * Groups with one message emit normal cards without `messages`.
 */
export function groupThreadCards(
  rankedUnrated: readonly ThreadCandidate[],
  threadMembers: readonly ThreadCandidate[],
  limit: number,
): ArticleCard[] {
  const byId = new Map<number, ThreadCandidate>();
  for (const item of rankedUnrated) byId.set(item.id, item);
  for (const item of threadMembers) byId.set(item.id, item);

  const bySource = new Map<number, Map<string, ThreadCandidate>>();
  for (const item of byId.values()) {
    let map = bySource.get(item.sourceId);
    if (!map) {
      map = new Map<string, ThreadCandidate>();
      bySource.set(item.sourceId, map);
    }
    map.set(item.externalId, item);
  }

  const groupKeysById = new Map<number, string>();
  const groups = new Map<string, ThreadCandidate[]>();
  for (const item of byId.values()) {
    const sourceMap = bySource.get(item.sourceId);
    const localKey = sourceMap ? groupKeyFor(item, sourceMap) : item.externalId;
    const fullKey = `${item.sourceId}\0${localKey}`;
    groupKeysById.set(item.id, fullKey);
    let members = groups.get(fullKey);
    if (!members) {
      members = [];
      groups.set(fullKey, members);
    }
    members.push(item);
  }

  const emitted = new Set<string>();
  const cards: ArticleCard[] = [];
  for (const candidate of rankedUnrated) {
    if (cards.length >= limit) break;
    const fullKey = groupKeysById.get(candidate.id);
    if (!fullKey || emitted.has(fullKey)) continue;
    emitted.add(fullKey);

    const members = groups.get(fullKey) ?? [candidate];
    if (members.length === 1) {
      cards.push({
        id: candidate.id,
        title: candidate.title,
        sourceId: candidate.sourceId,
        sourceTitle: candidate.sourceTitle,
        author: candidate.author,
        url: candidate.url,
        publishedAt: candidate.publishedAt?.toISOString() ?? null,
        rating: candidate.rating,
        score: candidate.score,
        contentHtml: candidate.contentHtml,
      });
      continue;
    }

    const sorted = [...members].sort((a, b) => messageTime(a) - messageTime(b) || a.id - b.id);
    const localKey = fullKey.slice(fullKey.indexOf("\0") + 1);
    const rootCandidate = sorted.find((m) => m.externalId === localKey);
    const root = rootCandidate ?? sorted[0] ?? candidate;
    const newest = sorted[sorted.length - 1] ?? candidate;
    const newestUnread = [...sorted].reverse().find((m) => !m.read) ?? newest;

    cards.push({
      id: newestUnread.id,
      title: rootCandidate ? root.title : cleanThreadTitle(root.title),
      sourceId: root.sourceId,
      sourceTitle: root.sourceTitle,
      author: root.author,
      url: root.url,
      publishedAt: newest.publishedAt?.toISOString() ?? null,
      rating: root.rating,
      score: candidate.score,
      contentHtml: newestUnread.contentHtml,
      messages: sorted.map((m) => ({
        id: m.id,
        title: m.title,
        author: m.author,
        url: m.url,
        publishedAt: m.publishedAt?.toISOString() ?? null,
        contentHtml: m.contentHtml,
        read: m.read,
      })),
    });
  }

  return cards;
}
