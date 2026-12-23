import {
  type ArticleCard,
  type FeedbackRequest,
  feedbackRequestSchema,
  type UndoRequest,
  undoRequestSchema,
} from "../src/shared/reader.ts";
import { syntheticArticles } from "../src/web/syntheticArticles.ts";
import { expect, openFirstArticle, test } from "./support/signedIn.ts";

const card: ArticleCard = {
  id: 401,
  title: "Example bridge reopens after repairs",
  sourceId: 1,
  sourceTitle: "Example News",
  author: null,
  url: "https://news.example/bridge",
  publishedAt: "2026-12-20T12:00:00Z",
  rating: null,
  score: null,
  contentHtml: "<p>The bridge is open again.</p>",
  story: [
    {
      id: 402,
      title: "Bridge open to traffic",
      sourceTitle: "Other Example",
      author: null,
      url: "https://other.example/bridge",
      publishedAt: "2026-12-20T11:00:00Z",
      rating: null,
    },
    {
      id: 403,
      title: "Example bridge closed",
      sourceTitle: "Example News",
      author: null,
      url: "https://news.example/closed",
      publishedAt: "2026-12-18T11:00:00Z",
      rating: "scrolledToEnd",
    },
  ],
};

test("shows a story as one card and rates its unrated articles", async ({ page }) => {
  const feedback: FeedbackRequest[] = [];
  const undone: UndoRequest[] = [];
  await page.route("**/api/queue", (route) => route.fulfill({ json: { articles: [card] } }));
  await page.route("**/api/feedback", async (route) => {
    feedback.push(feedbackRequestSchema.parse(route.request().postDataJSON()));
    await route.fulfill({ status: 204 });
  });

  await page.route("**/api/feedback/undo", async (route) => {
    undone.push(undoRequestSchema.parse(route.request().postDataJSON()));
    await route.fulfill({ status: 204 });
  });
  await page.route("**/api/articles/402", (route) =>
    route.fulfill({
      json: {
        article: {
          ...card,
          id: 402,
          contentHtml: "<p>Another report of the same.</p>",
          story: undefined,
        },
      },
    }),
  );

  await page.goto("/");
  await expect(page.getByRole("listitem")).toContainText(
    "More on a story you read · 1 more article on this story",
  );
  await openFirstArticle(page);

  const others = page.getByTestId("story-article");
  await expect(others).toHaveCount(2);
  await expect(others.nth(1)).toContainText("Already rated");
  await expect(page.getByText("Another report of the same.")).toBeHidden();
  await others.nth(0).locator("summary").click();
  await expect(page.getByText("Another report of the same.")).toBeVisible();

  await page.getByRole("button", { name: "Like", exact: true }).click();
  await expect(page.getByText("All caught up")).toBeVisible();
  await expect
    .poll(() => feedback)
    .toEqual([
      { articleId: 401, gesture: "swipeRight" },
      { articleId: 402, gesture: "scrolledToEnd" },
    ]);

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("button", { name: card.title })).toBeVisible();
  await expect.poll(() => undone).toEqual([{ articleId: 401 }, { articleId: 402 }]);
});

test("a story rated while more articles load does not come back", async ({ page }) => {
  const others = syntheticArticles.slice(0, 3);
  let loads = 0;
  // The second answer is from before the rating was saved, and has a new article of the story.
  await page.route("**/api/queue", (route) => {
    const story = [...(card.story ?? []), { ...card, id: 404, title: "Bridge update" }];
    const lead = loads++ === 0 ? card : { ...card, story };
    return route.fulfill({ json: { articles: [lead, ...others] } });
  });
  await page.route("**/api/feedback", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 500));
    await route.fulfill({ status: 204 });
  });
  await openFirstArticle(page);
  const refilled = page.waitForResponse("**/api/queue");
  await page.getByRole("button", { name: "Like", exact: true }).click();
  await refilled;
  await page.getByRole("button", { name: "Queue" }).click();
  await expect(page.getByRole("listitem")).toHaveCount(others.length);
  await expect(page.getByRole("button", { name: card.title })).toBeHidden();
});

test("undo drops a later article that takes the story as seen", async ({ page }) => {
  const later: ArticleCard = {
    ...card,
    id: 404,
    title: "Bridge update",
    story: [{ ...card, rating: "swipeRight" }],
  };
  const others = syntheticArticles.slice(0, 3);
  let loads = 0;
  await page.route("**/api/queue", (route) =>
    route.fulfill({ json: { articles: [loads++ === 0 ? card : later, ...others] } }),
  );
  await page.route(/\/api\/feedback/, (route) => route.fulfill({ status: 204 }));
  await openFirstArticle(page);
  const refilled = page.waitForResponse("**/api/queue");
  await page.getByRole("button", { name: "Like", exact: true }).click();
  await refilled;
  await page.getByRole("button", { name: "Queue" }).click();
  await expect(page.getByText(later.title)).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("button", { name: card.title })).toBeVisible();
  await expect(page.getByText(later.title)).toBeHidden();
});
