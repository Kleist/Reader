import type { Gesture } from "./feedback.ts";
import type { ArticleCard } from "./reader.ts";

/** Whether a subject starts a patch/RFC email (not a reply such as `Re: [PATCH ...]`). */
export function isPatchSubject(title: string): boolean {
  return /^\[[^\]]*\b(?:PATCH|RFC)\b[^\]]*\]/i.test(title.trim());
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
 * Every patch email (`[PATCH ...]`, `[RFC ...]`) is its own root so each patch
 * in a series (and each new revision) stays its own card, while replies walk
 * `inReplyTo` back to the patch or root message.
 */
export function groupKeyFor(
  article: ThreadLink,
  byExternalId: ReadonlyMap<string, ThreadLink>,
): string {
  if (isPatchSubject(article.title)) return article.externalId;
  const visited = new Set<string>([article.externalId]);
  let cur = article;
  while (cur.inReplyTo) {
    const parent = byExternalId.get(cur.inReplyTo);
    // Group sibling replies that point at the same un-fetched parent message.
    if (!parent) return cur.inReplyTo;
    if (visited.has(parent.externalId)) return [...visited].sort()[0] ?? cur.externalId;
    if (isPatchSubject(parent.title)) return parent.externalId;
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
