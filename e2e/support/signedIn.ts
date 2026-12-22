import { test as base, type Page, type Route } from "@playwright/test";
import {
  createMemoryReaderClient,
  type ListFilter,
  listQuerySchema,
  sourceCountsQuerySchema,
} from "../../src/shared/reader.ts";
import type { Source } from "../../src/shared/sources.ts";
import { syntheticArticles } from "../../src/web/syntheticArticles.ts";

export { expect } from "@playwright/test";

/** The sources the synthetic articles come from. */
const sources: Source[] = syntheticArticles.map(({ sourceId, sourceTitle }) => ({
  id: sourceId,
  kind: "feed",
  title: sourceTitle,
  url: `https://example.com/feeds/${sourceId}`,
  enabled: true,
  lastFetchedAt: null,
}));

const queryOf = (route: Route) => Object.fromEntries(new URL(route.request().url()).searchParams);

/** The filter a list request asks for, as the server reads it. */
function filterOf(route: Route): ListFilter {
  return { sourceId: listQuerySchema.parse(queryOf(route)).source };
}

/**
 * Tests that start signed in. E2E cannot finish GitHub's OAuth flow, so the
 * page is told it has a session, and the queue API is answered from the
 * synthetic articles: the e2e server has no database.
 */
export const test = base.extend({
  page: async ({ page }, use) => {
    const { client } = createMemoryReaderClient(syntheticArticles);
    await page.route("**/api/auth/me", (route) => route.fulfill({ json: { login: "e2e-user" } }));
    await page.route("**/api/sources", (route) => route.fulfill({ json: { sources } }));
    await page.route("**/api/articles/*", async (route) => {
      const rawId = new URL(route.request().url()).pathname.split("/").pop() ?? "";
      if (!/^[1-9]\d*$/.test(rawId) || !Number.isSafeInteger(Number(rawId))) {
        await route.fulfill({ status: 400, json: { error: "Invalid article id" } });
        return;
      }
      try {
        const article = await client.fetchArticle(Number(rawId));
        await route.fulfill({ json: { article } });
      } catch {
        await route.fulfill({ status: 404, json: { error: "Unknown article" } });
      }
    });
    await page.route(/\/api\/queue(\?|$)/, async (route) =>
      route.fulfill({ json: { articles: await client.fetchQueue(filterOf(route)) } }),
    );
    await page.route(/\/api\/reading-list(\?|$)/, async (route) =>
      route.fulfill({ json: { articles: await client.fetchReadingList(filterOf(route)) } }),
    );
    await page.route(/\/api\/history(\?|$)/, async (route) =>
      route.fulfill({ json: { articles: await client.fetchHistory(filterOf(route)) } }),
    );
    await page.route(/\/api\/loved(\?|$)/, async (route) =>
      route.fulfill({
        json: { articles: await client.fetchHistory({ ...filterOf(route), loved: true }) },
      }),
    );
    await page.route("**/api/source-counts?*", async (route) => {
      const { list } = sourceCountsQuerySchema.parse(queryOf(route));
      await route.fulfill({ json: { counts: await client.fetchSourceCounts(list) } });
    });
    await page.route("**/api/feedback", async (route) => {
      await client.sendFeedback(route.request().postDataJSON());
      await route.fulfill({ status: 204 });
    });
    await page.route("**/api/feedback/undo", async (route) => {
      await client.undoFeedback(route.request().postDataJSON());
      await route.fulfill({ status: 204 });
    });
    await use(page);
  },
});

/** Opens the app and the first article in the queue list, as the reading tests start. */
export async function openFirstArticle(page: Page) {
  await page.goto("/");
  await page.getByRole("listitem").first().getByRole("button").first().click();
}
