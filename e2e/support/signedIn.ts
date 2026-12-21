import { test as base, type Page } from "@playwright/test";
import { createMemoryReaderClient } from "../../src/shared/reader.ts";
import { syntheticArticles } from "../../src/web/syntheticArticles.ts";

export { expect } from "@playwright/test";

/**
 * Tests that start signed in. E2E cannot finish GitHub's OAuth flow, so the
 * page is told it has a session, and the queue API is answered from the
 * synthetic articles: the e2e server has no database.
 */
export const test = base.extend({
  page: async ({ page }, use) => {
    const { client } = createMemoryReaderClient(syntheticArticles);
    await page.route("**/api/auth/me", (route) => route.fulfill({ json: { login: "e2e-user" } }));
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
    await page.route("**/api/queue", async (route) =>
      route.fulfill({ json: { articles: await client.fetchQueue() } }),
    );
    await page.route("**/api/reading-list", async (route) =>
      route.fulfill({ json: { articles: await client.fetchReadingList() } }),
    );
    await page.route("**/api/history", async (route) =>
      route.fulfill({ json: { articles: await client.fetchHistory() } }),
    );
    await page.route("**/api/loved", async (route) =>
      route.fulfill({ json: { articles: await client.fetchHistory({ loved: true }) } }),
    );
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
