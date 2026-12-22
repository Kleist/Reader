import {
  articleResponseSchema,
  type ListFilter,
  queueResponseSchema,
  type ReaderClient,
  readingListResponseSchema,
  SignedOutError,
  sourceCountsResponseSchema,
} from "../shared/reader.ts";

type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

/** A list's path, with its filter as the query string. */
function listPath(path: string, { sourceId }: ListFilter): string {
  return sourceId === undefined ? path : `${path}?source=${sourceId}`;
}

/** The reading queue over the server API (src/server/queue.ts). */
export function createHttpReaderClient(fetchFn: FetchFn = (url, init) => fetch(url, init)) {
  const client: ReaderClient = {
    async fetchArticle(articleId) {
      const res = await fetchFn(`/api/articles/${articleId}`);
      if (res.status === 401) throw new SignedOutError();
      if (!res.ok) throw new Error(`GET /api/articles/${articleId} failed: ${res.status}`);
      return articleResponseSchema.parse(await res.json()).article;
    },
    async fetchQueue(filter = {}) {
      const res = await fetchFn(listPath("/api/queue", filter));
      if (res.status === 401) throw new SignedOutError();
      if (!res.ok) throw new Error(`GET /api/queue failed: ${res.status}`);
      return queueResponseSchema.parse(await res.json()).articles;
    },
    async fetchExplore() {
      const res = await fetchFn("/api/explore");
      if (res.status === 401) throw new SignedOutError();
      if (!res.ok) throw new Error(`GET /api/explore failed: ${res.status}`);
      return queueResponseSchema.parse(await res.json()).articles;
    },
    async fetchReadingList(filter = {}) {
      const res = await fetchFn(listPath("/api/reading-list", filter));
      if (res.status === 401) throw new SignedOutError();
      if (!res.ok) throw new Error(`GET /api/reading-list failed: ${res.status}`);
      return readingListResponseSchema.parse(await res.json()).articles;
    },
    async fetchHistory({ loved = false, ...filter } = {}) {
      const path = loved ? "/api/loved" : "/api/history";
      const res = await fetchFn(listPath(path, filter));
      if (res.status === 401) throw new SignedOutError();
      if (!res.ok) throw new Error(`GET ${path} failed: ${res.status}`);
      return readingListResponseSchema.parse(await res.json()).articles;
    },
    async fetchSourceCounts(list) {
      const res = await fetchFn(`/api/source-counts?list=${list}`);
      if (res.status === 401) throw new SignedOutError();
      if (!res.ok) throw new Error(`GET /api/source-counts failed: ${res.status}`);
      return sourceCountsResponseSchema.parse(await res.json()).counts;
    },
    async sendFeedback(request) {
      const res = await fetchFn("/api/feedback", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(request),
      });
      if (res.status === 401) throw new SignedOutError();
      if (!res.ok) throw new Error(`POST /api/feedback failed: ${res.status}`);
    },
    async undoFeedback(request) {
      const res = await fetchFn("/api/feedback/undo", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(request),
      });
      if (res.status === 401) throw new SignedOutError();
      if (!res.ok) throw new Error(`POST /api/feedback/undo failed: ${res.status}`);
    },
  };
  return client;
}
