import { test as base } from "@playwright/test";

export { expect } from "@playwright/test";

/**
 * Tests that start signed in. E2E cannot finish GitHub's OAuth flow, so the
 * page is told it has a session; the reading view still uses synthetic data.
 */
export const test = base.extend({
  page: async ({ page }, use) => {
    await page.route("**/api/auth/me", (route) => route.fulfill({ json: { login: "e2e-user" } }));
    await use(page);
  },
});
