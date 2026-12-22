import type { ArticleCard } from "../shared/reader.ts";

/**
 * Made-up articles for tests: e2e answers the queue API with these. Never
 * put real subscriptions or articles here: the repo is public.
 */

function paragraphs(topic: string, count: number): string {
  return Array.from(
    { length: count },
    (_, i) =>
      `<p>Paragraph ${i + 1} about ${topic}. This text is synthetic filler that stands in for a real article, long enough to wrap over several lines on a phone so that the reading view has something to scroll through.</p>`,
  ).join("");
}

export const syntheticArticles: readonly ArticleCard[] = [
  {
    id: 1,
    title: "A long read about tidal power",
    sourceId: 1,
    sourceTitle: "Example Science Blog",
    author: "Alex Example",
    url: "https://example.com/tidal-power",
    publishedAt: "2026-12-18T08:30:00Z",
    rating: null,
    score: 0.92,
    contentHtml: `<p>Tides move enormous amounts of water twice a day.</p><h3>Why it matters</h3>${paragraphs("tidal power", 14)}<blockquote>A quoted passage, for styling.</blockquote><p>Read more at <a href="https://example.com/more">the example site</a>.</p>`,
  },
  {
    id: 2,
    title: "Sanitizer check: this article carries a script",
    sourceId: 2,
    sourceTitle: "Synthetic Test Feed",
    author: null,
    url: "https://example.org/sanitizer",
    publishedAt: "2026-12-17T21:05:00Z",
    rating: null,
    score: 0.71,
    contentHtml: `<p>The markup below tries to run code. It must render as plain content.</p><img src="/missing-image.png" alt="" onerror="window.readerXss = true"><script>window.readerXss = true</script><p style="color: red">Inline styles are dropped.</p>${paragraphs("sanitizing HTML", 3)}`,
  },
  {
    id: 3,
    title: "Kort nyhed: ny cykelsti åbner i byen",
    sourceId: 3,
    sourceTitle: "Eksempel Nyheder",
    author: null,
    url: "https://example.dk/cykelsti",
    publishedAt: "2026-12-17T12:00:00Z",
    rating: null,
    score: 0.55,
    contentHtml: "<p>En kort, syntetisk nyhed på dansk. Den nye cykelsti åbner på mandag.</p>",
  },
  {
    id: 4,
    title: "Show HN: A tiny text editor in 500 lines",
    sourceId: 4,
    sourceTitle: "Hacker News",
    author: "example_user",
    url: "https://example.net/editor",
    publishedAt: "2026-12-16T17:45:00Z",
    rating: null,
    score: 0.38,
    contentHtml: `<p>A small editor written as an exercise.</p><pre><code>// A long line, so the block scrolls sideways on a phone: render(buffer, cursor, selection, viewport);
while (running) {
  render(buffer);\n  handle(readKey());\n}</code></pre>${paragraphs("text editors", 6)}`,
  },
  {
    id: 5,
    title: "Patch series: tidy up an example driver",
    sourceId: 5,
    sourceTitle: "Example kernel list",
    author: "Sam Sample",
    url: null,
    publishedAt: null,
    rating: null,
    score: null,
    contentHtml: null,
  },
];
