import { syntheticArticles } from "../src/web/syntheticArticles.ts";
import { expect, test } from "./support/signedIn.ts";

function title(index: number): string {
  const article = syntheticArticles[index];
  if (!article) throw new Error(`No synthetic article ${index}`);
  return article.title;
}

const articleHeading = (index: number) => ({ name: title(index), level: 2 });

test("shows one article at a time with its source", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", articleHeading(0))).toBeVisible();
  await expect(page.getByText("Example Science Blog")).toBeVisible();
  await expect(page.getByRole("heading", articleHeading(1))).toHaveCount(0);
  await expect(page.getByText(`${syntheticArticles.length} left`)).toBeVisible();
});

test("the buttons rate the article and advance", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Like", exact: true }).click();
  await expect(page.getByRole("heading", articleHeading(1))).toBeVisible();
  await expect(page.getByRole("status")).toHaveText(`Liked and saved for later: ${title(0)}`);
  await page.getByRole("button", { name: "Don't like" }).click();
  await expect(page.getByRole("heading", articleHeading(2))).toBeVisible();
  await expect(page.getByRole("status")).toHaveText(`Disliked: ${title(1)}`);
});

test("shows an empty state when the queue is done", async ({ page }) => {
  await page.goto("/");
  for (let left = syntheticArticles.length; left > 0; left--) {
    await expect(page.getByText(`${left} left`)).toBeVisible();
    await page.getByRole("button", { name: "Don't like" }).click();
  }
  await expect(page.getByRole("heading", { name: "All caught up" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Like", exact: true })).toHaveCount(0);
});

test("article HTML is sanitized", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Don't like" }).click();
  await expect(page.getByRole("heading", articleHeading(1))).toBeVisible();
  const content = page.getByRole("article").getByTestId("article-content");
  await expect(content.getByText("Inline styles are dropped.")).toBeVisible();
  await expect(content.locator("script, [onerror], [style]")).toHaveCount(0);
  await page.waitForLoadState("networkidle");
  expect(await page.evaluate(() => "readerXss" in window)).toBe(false);
});

test("signing out leaves the reading view", async ({ page }) => {
  await page.route("**/api/auth/logout", (route) => route.fulfill({ json: { ok: true } }));
  await page.goto("/");
  await page.getByRole("button", { name: "Sign out e2e-user" }).click();
  await expect(page.getByRole("link", { name: "Sign in with GitHub" })).toBeVisible();
  await expect(page.getByRole("article")).toHaveCount(0);
});
