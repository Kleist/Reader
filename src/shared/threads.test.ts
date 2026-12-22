import { describe, expect, it } from "vitest";
import {
  cleanThreadTitle,
  groupKeyFor,
  groupThreadCards,
  isPatchSubject,
  type ThreadCandidate,
} from "./threads.ts";

function makeCandidate(
  overrides: Partial<ThreadCandidate> & { id: number; externalId: string },
): ThreadCandidate {
  return {
    sourceId: 1,
    inReplyTo: null,
    title: `Title ${overrides.externalId}`,
    sourceTitle: "linux-media",
    author: "Dev Example",
    url: `https://lore.kernel.org/linux-media/${overrides.externalId}/`,
    publishedAt: new Date("2026-12-20T12:00:00Z"),
    fetchedAt: new Date("2026-12-20T12:00:00Z"),
    rating: null,
    score: null,
    contentHtml: `<pre>${overrides.externalId}</pre>`,
    read: false,
    ...overrides,
  };
}

describe("isPatchSubject", () => {
  it("recognizes patch and RFC subjects but not replies", () => {
    expect(isPatchSubject("[PATCH] fix foo")).toBe(true);
    expect(isPatchSubject("[PATCH 1/3] media: widget: Add stream")).toBe(true);
    expect(isPatchSubject("[PATCH v2 0/4] Cover letter")).toBe(true);
    expect(isPatchSubject("[PATCH net-next v3 2/5] net: bar")).toBe(true);
    expect(isPatchSubject("[RFC PATCH 1/2] mm: idea")).toBe(true);
    expect(isPatchSubject("Re: [PATCH 1/3] media: widget: Add stream")).toBe(false);
    expect(isPatchSubject("Aw: [PATCH 1/3] media: widget: Add stream")).toBe(false);
    expect(isPatchSubject("Fwd: [PATCH] fix foo")).toBe(false);
    expect(isPatchSubject("Plain discussion topic")).toBe(false);
  });
});

describe("cleanThreadTitle", () => {
  it("strips stacked reply prefixes", () => {
    expect(cleanThreadTitle("Re: [PATCH 1/2] foo")).toBe("[PATCH 1/2] foo");
    expect(cleanThreadTitle("Re: Aw: Fwd: Topic")).toBe("Topic");
    expect(cleanThreadTitle("[PATCH 1/2] foo")).toBe("[PATCH 1/2] foo");
  });
});

describe("groupThreadCards", () => {
  it("keeps patch series items as separate cards and groups replies onto their patch", () => {
    const cover = makeCandidate({
      id: 1,
      externalId: "patch-0",
      title: "[PATCH 0/2] Series cover letter",
      publishedAt: new Date("2026-12-20T10:00:00Z"),
    });
    const patch1 = makeCandidate({
      id: 2,
      externalId: "patch-1",
      inReplyTo: "patch-0",
      title: "[PATCH 1/2] First patch",
      publishedAt: new Date("2026-12-20T10:01:00Z"),
    });
    const patch2 = makeCandidate({
      id: 3,
      externalId: "patch-2",
      inReplyTo: "patch-0",
      title: "[PATCH 2/2] Second patch",
      publishedAt: new Date("2026-12-20T10:02:00Z"),
    });
    const reply1 = makeCandidate({
      id: 4,
      externalId: "reply-1",
      inReplyTo: "patch-1",
      title: "Re: [PATCH 1/2] First patch",
      author: "Reviewer A",
      publishedAt: new Date("2026-12-20T11:00:00Z"),
    });
    const reply2 = makeCandidate({
      id: 5,
      externalId: "reply-2",
      inReplyTo: "reply-1",
      title: "Re: [PATCH 1/2] First patch",
      author: "Dev Example",
      publishedAt: new Date("2026-12-20T12:00:00Z"),
    });
    const coverReply = makeCandidate({
      id: 6,
      externalId: "cover-reply",
      inReplyTo: "patch-0",
      title: "Re: [PATCH 0/2] Series cover letter",
      author: "Reviewer B",
      publishedAt: new Date("2026-12-20T12:30:00Z"),
    });

    const all = [coverReply, reply2, reply1, patch2, patch1, cover];
    const cards = groupThreadCards(all, all, 10);

    expect(cards).toHaveLength(3);
    expect(cards[0]?.title).toBe("[PATCH 0/2] Series cover letter");
    expect(cards[0]?.messages?.map((m) => m.id)).toEqual([1, 6]);
    expect(cards[1]?.title).toBe("[PATCH 1/2] First patch");
    expect(cards[1]?.messages?.map((m) => m.id)).toEqual([2, 4, 5]);
    expect(cards[2]?.title).toBe("[PATCH 2/2] Second patch");
    expect(cards[2]?.messages).toBeUndefined();
  });

  it("keeps a v2 patch replying to v1 as its own card", () => {
    const v1 = makeCandidate({ id: 1, externalId: "v1-1", title: "[PATCH v1 1/2] Foo" });
    const v2 = makeCandidate({
      id: 2,
      externalId: "v2-1",
      inReplyTo: "v1-1",
      title: "[PATCH v2 1/2] Foo",
    });
    const cards = groupThreadCards([v2, v1], [v2, v1], 10);
    expect(cards).toHaveLength(2);
    expect(cards.map((c) => c.title)).toEqual(["[PATCH v2 1/2] Foo", "[PATCH v1 1/2] Foo"]);
  });

  it("includes previously read patch with read: true alongside new unread reply", () => {
    const patch1 = makeCandidate({
      id: 1,
      externalId: "patch-1",
      title: "[PATCH 1/2] Foo",
      publishedAt: new Date("2026-12-20T10:00:00Z"),
      read: true,
    });
    const reply = makeCandidate({
      id: 2,
      externalId: "reply-1",
      inReplyTo: "patch-1",
      title: "Re: [PATCH 1/2] Foo",
      publishedAt: new Date("2026-12-20T11:00:00Z"),
      read: false,
    });
    const cards = groupThreadCards([reply], [patch1, reply], 10);
    expect(cards).toHaveLength(1);
    expect(cards[0]?.id).toBe(2);
    expect(cards[0]?.title).toBe("[PATCH 1/2] Foo");
    expect(cards[0]?.messages?.map((m) => ({ id: m.id, read: m.read }))).toEqual([
      { id: 1, read: true },
      { id: 2, read: false },
    ]);
  });

  it("groups non-patch discussion threads and orphan sibling replies", () => {
    const topic = makeCandidate({
      id: 1,
      externalId: "topic",
      title: "Discussion topic",
      publishedAt: new Date("2026-12-20T09:00:00Z"),
    });
    const re1 = makeCandidate({
      id: 2,
      externalId: "re1",
      inReplyTo: "topic",
      title: "Re: Discussion topic",
      publishedAt: new Date("2026-12-20T10:00:00Z"),
    });
    const re2 = makeCandidate({
      id: 3,
      externalId: "re2",
      inReplyTo: "re1",
      title: "Re: Discussion topic",
      publishedAt: new Date("2026-12-20T11:00:00Z"),
    });
    const orphanA = makeCandidate({
      id: 4,
      externalId: "orphan-a",
      inReplyTo: "missing-root",
      title: "Re: Missing root",
      publishedAt: new Date("2026-12-20T10:00:00Z"),
    });
    const orphanB = makeCandidate({
      id: 5,
      externalId: "orphan-b",
      inReplyTo: "missing-root",
      title: "Re: Missing root",
      publishedAt: new Date("2026-12-20T11:00:00Z"),
    });

    const all = [re2, orphanB, re1, orphanA, topic];
    const cards = groupThreadCards(all, all, 10);
    expect(cards).toHaveLength(2);
    expect(cards[0]?.title).toBe("Discussion topic");
    expect(cards[0]?.messages?.map((m) => m.id)).toEqual([1, 2, 3]);
    expect(cards[1]?.title).toBe("Missing root");
    expect(cards[1]?.messages?.map((m) => m.id)).toEqual([4, 5]);
  });

  it("terminates on cycles", () => {
    const a = makeCandidate({ id: 1, externalId: "a", inReplyTo: "b", title: "Re: Loop" });
    const b = makeCandidate({ id: 2, externalId: "b", inReplyTo: "a", title: "Re: Loop" });
    const map = new Map([
      ["a", a],
      ["b", b],
    ]);
    expect(groupKeyFor(a, map)).toBe("a");
    expect(groupKeyFor(b, map)).toBe("a");
  });

  it("leaves regular unthreaded articles without messages", () => {
    const article = makeCandidate({ id: 1, externalId: "blog-1", title: "Regular Post" });
    const cards = groupThreadCards([article], [article], 10);
    expect(cards).toHaveLength(1);
    expect(cards[0]?.messages).toBeUndefined();
  });
});
