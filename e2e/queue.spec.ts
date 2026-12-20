import { createMemoryReaderClient } from "../src/shared/reader.ts";
import { syntheticArticles } from "../src/web/syntheticArticles.ts";
import { expect, test } from "./support/signedIn.ts";

const heading = (index: number) => {
  const article = syntheticArticles[index];
  if (!article) throw new Error(`No synthetic article ${index}`);
  return { name: article.title, level: 2 };
};

test("asks for more articles as the queue runs low", async ({ page }) => {
  // A server that hands out four articles at a time.
  const { client } = createMemoryReaderClient(syntheticArticles);
  await page.route("**/api/queue", async (route) =>
    route.fulfill({ json: { articles: (await client.fetchQueue()).slice(0, 4) } }),
  );
  await page.route("**/api/feedback", async (route) => {
    await client.sendFeedback(route.request().postDataJSON());
    await route.fulfill({ status: 204 });
  });

  await page.goto("/");
  for (let i = 0; i < syntheticArticles.length; i++) {
    await expect(page.getByRole("heading", heading(i))).toBeVisible();
    await page.getByRole("button", { name: "Don't like" }).click();
  }
  await expect(page.getByRole("heading", { name: "All caught up" })).toBeVisible();
});

test("puts the article back when its rating is not saved", async ({ page }) => {
  await page.route("**/api/feedback", (route) => route.fulfill({ status: 500, json: {} }));
  await page.goto("/");
  await expect(page.getByRole("heading", heading(0))).toBeVisible();
  await page.getByRole("button", { name: "Like", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Could not save your rating");
  await expect(page.getByRole("heading", heading(0))).toBeVisible();
  await expect(page.getByText(`${syntheticArticles.length} left`)).toBeVisible();
});

test("offers to sign in again when the session is gone", async ({ page }) => {
  await page.route("**/api/feedback", (route) =>
    route.fulfill({ status: 401, json: { error: "Not signed in" } }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Don't like" }).click();
  await expect(page.getByRole("alert")).toContainText("You have been signed out.");
  await expect(page.getByRole("link", { name: "Sign in again" })).toHaveAttribute(
    "href",
    "/api/auth/login",
  );
  await expect(page.getByRole("heading", heading(0))).toBeVisible();
});
