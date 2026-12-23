import { createMemoryReaderClient } from "../src/shared/reader.ts";
import { syntheticArticles } from "../src/web/syntheticArticles.ts";
import { dragRow } from "./support/drag.ts";
import { expect, openFirstArticle, test } from "./support/signedIn.ts";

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

  await openFirstArticle(page);
  for (let i = 0; i < syntheticArticles.length; i++) {
    await expect(page.getByRole("heading", heading(i))).toBeVisible();
    await page.getByRole("button", { name: "Don't like" }).click();
  }
  await expect(page.getByRole("heading", { name: "All caught up" })).toBeVisible();
});

test("asks for more articles while ratings are still on their way", async ({ page }) => {
  let requests = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/api/queue")) requests++;
  });
  await page.route("**/api/feedback", () => {}); // Never answered.
  await openFirstArticle(page);
  await expect(page.getByRole("heading", heading(0))).toBeVisible();
  expect(requests).toBe(1);
  await page.getByRole("button", { name: "Don't like" }).click();
  await expect(page.getByRole("heading", heading(1))).toBeVisible();
  await page.getByRole("button", { name: "Don't like" }).click();
  await expect(page.getByText("3 left")).toBeVisible();
  await expect.poll(() => requests).toBe(2);
});

test("puts the article back when its rating is not saved", async ({ page }) => {
  await page.route("**/api/feedback", (route) => route.fulfill({ status: 500, json: {} }));
  await openFirstArticle(page);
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
  await openFirstArticle(page);
  await page.getByRole("button", { name: "Don't like" }).click();
  await expect(page.getByRole("alert")).toContainText("You have been signed out.");
  await expect(page.getByRole("link", { name: "Sign in again" })).toHaveAttribute(
    "href",
    "/api/auth/login",
  );
  await expect(page.getByRole("heading", heading(0))).toBeVisible();
});

test("shows the queue as a list, and Back returns from an article to it", async ({
  page,
  hasTouch,
}) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Queue", level: 2 })).toBeVisible();
  const rows = page.getByRole("listitem");
  await expect(rows).toHaveCount(syntheticArticles.length);
  await expect(rows.first()).toContainText(syntheticArticles[0]?.title ?? "");
  await expect(rows.first().getByTestId("score")).toHaveText("92% match");

  // Opening an article and rating it moves on to the next one, as before.
  await rows.nth(1).getByRole("button").click();
  await expect(page.getByRole("heading", heading(1))).toBeVisible();
  await page.getByRole("button", { name: "Don't like" }).click();
  await expect(page.getByRole("heading", heading(2))).toBeVisible();

  // Back, from the app or the browser, returns to the list.
  await page.getByRole("button", { name: "Queue" }).click();
  await expect(page.getByRole("heading", { name: "Queue", level: 2 })).toBeVisible();
  await expect(rows).toHaveCount(syntheticArticles.length - 1);
  await rows.first().getByRole("button").click();
  await expect(page.getByRole("heading", heading(0))).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Queue", level: 2 })).toBeVisible();

  // Rows can be rated straight from the list with a swipe.
  await dragRow(page, hasTouch, rows.first(), 180);
  await expect(page.getByRole("status")).toHaveText(
    `Liked and saved for later: ${syntheticArticles[0]?.title}`,
  );
  await expect(rows).toHaveCount(syntheticArticles.length - 2);
});

test("an entry for an article that has left the queue shows the list, and Back still works", async ({
  page,
  hasTouch,
}) => {
  const menu = page.getByRole("dialog", { name: "Navigation" });
  await page.goto("/");
  await page.getByRole("button", { name: "Menu" }).click();
  await menu.getByRole("button", { name: "Reading list" }).click();
  await expect(page.getByRole("heading", { name: "Reading list", level: 2 })).toBeVisible();
  await page.getByRole("button", { name: "Menu" }).click();
  await menu.getByRole("button", { name: "Queue" }).click();

  const rows = page.getByRole("listitem");
  await rows.first().getByRole("button").click();
  await expect(page.getByRole("heading", heading(0))).toBeVisible();
  await page.goBack();
  await dragRow(page, hasTouch, rows.first(), -180);
  await expect(rows).toHaveCount(syntheticArticles.length - 1);

  // Forward to the article that was just rated from the list: it is gone, so the list shows.
  await page.goForward();
  await expect(page.getByRole("heading", { name: "Queue", level: 2 })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Reading list", level: 2 })).toBeVisible();
});

test("says when an article has no score yet", async ({ page }) => {
  await page.goto("/");
  const unscored = syntheticArticles.find((article) => article.score === null);
  if (!unscored) throw new Error("Need an unscored synthetic article");
  const row = page.getByRole("listitem").filter({ hasText: unscored.title });
  await expect(row.getByTestId("score")).toHaveText("No score yet");
});

test("colors scores by how good the match is", async ({ page }) => {
  // Both sides of each boundary, where the rounded number decides: 79.6% shows as 80%.
  const scores = [1, 0.796, 0.794, 0.6, 0.59, 0.4, 0.39, 0.2, 0.19, 0];
  const [article] = syntheticArticles;
  if (!article) throw new Error("Need a synthetic article");
  await page.route("**/api/queue", (route) =>
    route.fulfill({
      json: { articles: scores.map((score, i) => ({ ...article, id: i + 1, score })) },
    }),
  );
  await page.goto("/");
  const badges = page.getByRole("listitem").getByTestId("score");
  await expect(badges).toHaveCount(scores.length);
  const colors = await badges.evaluateAll((all) => all.map((el) => getComputedStyle(el).color));
  const pairs = [0, 2, 4, 6, 8].map((i) => colors.slice(i, i + 2));
  for (const [upper, lower] of pairs) expect(upper).toBe(lower);
  expect(new Set(colors).size).toBe(5);
  await expect(badges.first()).toHaveClass(/text-emerald/);
  await expect(badges.last()).toHaveClass(/text-red/);
});

test("shows how old an article is next to its score", async ({ page }) => {
  const [article] = syntheticArticles;
  if (!article?.publishedAt) throw new Error("Need a dated synthetic article");
  await page.clock.setFixedTime(new Date(Date.parse(article.publishedAt) + 2 * 3_600_000));
  await openFirstArticle(page);
  await expect(page.getByRole("article").getByTestId("age")).toHaveText("2 h");
  await page.getByRole("button", { name: "Queue" }).click();
  await expect(page.getByRole("listitem").first().getByTestId("age")).toHaveText("2 h");

  // Left open in the background, then brought back three hours later.
  await page.clock.setFixedTime(new Date(Date.parse(article.publishedAt) + 5 * 3_600_000));
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.getByRole("listitem").first().getByTestId("age")).toHaveText("5 h");
});
