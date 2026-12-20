import { test as base } from "@playwright/test";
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
    await page.route("**/api/queue", async (route) =>
      route.fulfill({ json: { articles: await client.fetchQueue() } }),
    );
    await page.route("**/api/reading-list", async (route) =>
      route.fulfill({ json: { articles: await client.fetchReadingList() } }),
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
