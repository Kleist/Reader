import type { Page } from "@playwright/test";
import { type ArticleCard, createMemoryReaderClient } from "../src/shared/reader.ts";
import { dragRow } from "./support/drag.ts";
import { expect, test } from "./support/signedIn.ts";

const post = (id: number, title: string, found: ArticleCard["found"]): ArticleCard => ({
  id,
  title,
  sourceId: id,
  sourceTitle: `Site ${id}`,
  author: null,
  url: `https://site${id}.example/post`,
  publishedAt: "2026-12-18T08:30:00Z",
  rating: null,
  score: null,
  contentHtml: `<p>All about ${title}.</p>`,
  found,
});

const posts = [
  post(101, "On moss", { reason: "random", viaTitle: null }),
  post(105, "Slugs, again", { reason: "lemmy", viaTitle: null }),
  post(102, "Lexers", { reason: "liked", viaTitle: "Writing a parser" }),
  post(103, "Tiny kernels", { reason: "hackernews", viaTitle: "Show HN" }),
];

/** Opens Explore with these posts. A liked post's site joins the sources, as on the server. */
async function openExplore(page: Page, articles: ArticleCard[] = posts) {
  const { client, sent, undone } = createMemoryReaderClient(articles);
  await page.route("**/api/explore", async (route) =>
    route.fulfill({ json: { articles: await client.fetchExplore() } }),
  );
  await page.route("**/api/feedback", async (route) => {
    await client.sendFeedback(route.request().postDataJSON());
    await route.fulfill({ status: 204 });
  });
  await page.route("**/api/feedback/undo", async (route) => {
    await client.undoFeedback(route.request().postDataJSON());
    await route.fulfill({ status: 204 });
  });
  await page.route("**/api/sources", async (route) => {
    const liked = (await client.fetchHistory()).filter((a) => a.rating !== "swipeLeft");
    await route.fulfill({
      json: {
        // Two of the owner's own: the filter is not shown for a single source.
        sources: [1, 2, ...liked.map((a) => a.sourceId)].map((id) => ({
          id,
          kind: "feed",
          title: `Site ${id}`,
          url: `https://site${id}.example/feed`,
          enabled: true,
          lastFetchedAt: null,
        })),
      },
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Menu" }).click();
  await page
    .getByRole("dialog", { name: "Navigation" })
    .getByRole("button", { name: "Explore" })
    .click();
  await expect(page.getByRole("heading", { name: "Explore" })).toBeVisible();
  return { sent, undone };
}

test("Explore lists posts with their site and how it was found", async ({ page }) => {
  await openExplore(page);
  await expect(page.getByRole("article", { name: "On moss" })).toContainText("Site 101");
  await expect(page.getByRole("article", { name: "On moss" })).toContainText("Picked at random");
  await expect(page.getByRole("article", { name: "Slugs, again" })).toContainText(
    "Picked at random from Lemmy",
  );
  await expect(page.getByRole("article", { name: "Lexers" })).toContainText(
    "Linked from “Writing a parser”, which you liked",
  );
  await expect(page.getByRole("article", { name: "Tiny kernels" })).toContainText(
    "Seen on Hacker News",
  );
});

test("swiping a post in Explore rates it, and a like adds its site to the sources", async ({
  page,
  hasTouch,
}) => {
  const { sent } = await openExplore(page);
  await dragRow(page, hasTouch, page.getByRole("article", { name: "Lexers" }), -250);
  await expect(page.getByRole("article", { name: "Lexers" })).toBeHidden();
  await dragRow(page, hasTouch, page.getByRole("article", { name: "On moss" }), 250);
  await expect(page.getByRole("article", { name: "On moss" })).toBeHidden();
  await expect(page.getByRole("status")).toContainText("Site 101 is now one of your sources.");
  await expect
    .poll(() => sent)
    .toEqual([
      { articleId: 102, gesture: "swipeLeft" },
      { articleId: 101, gesture: "swipeRight" },
    ]);

  const filter = page.getByLabel("Filter by source");
  await page.goBack();
  await expect(filter.getByRole("option", { name: "Site 101" })).toBeAttached();
  await expect(filter.getByRole("option", { name: "Site 102" })).not.toBeAttached();
});

test("a post in Explore opens, moves on when rated, and can be undone", async ({ page }) => {
  const { sent, undone } = await openExplore(page);
  await page.getByRole("button", { name: "On moss" }).click();
  await expect(page.getByText("All about On moss.")).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => sent).toEqual([{ articleId: 101, gesture: "swipeRight" }]);
  await expect(page.getByText("All about Slugs, again.")).toBeVisible();
  await page.keyboard.press("u");
  await expect(page.getByText("All about On moss.")).toBeVisible();
  await expect.poll(() => undone).toEqual([{ articleId: 101 }]);
  await page.getByRole("button", { name: "Explore" }).click();
  await expect(page.getByRole("article")).toHaveCount(4);
});

test("Explore says so when there is nothing new", async ({ page }) => {
  await openExplore(page, []);
  await expect(page.getByRole("heading", { name: "Nothing new right now" })).toBeVisible();
});

test("an empty queue shows the other posts of a site liked in Explore", async ({ page }) => {
  let liked = false;
  await page.route(/\/api\/queue(\?|$)/, (route) =>
    route.fulfill({
      json: { articles: liked ? [post(104, "More moss", undefined)] : [] },
    }),
  );
  const { sent } = await openExplore(page);
  await page.getByRole("button", { name: "On moss" }).click();
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => sent).toHaveLength(1);
  liked = true;
  await page.getByRole("button", { name: "Menu" }).click();
  await page
    .getByRole("dialog", { name: "Navigation" })
    .getByRole("button", { name: "Queue" })
    .click();
  await expect(page.getByRole("article", { name: "More moss" })).toBeVisible();
});
