import { syntheticArticles } from "../src/web/syntheticArticles.ts";
import { expect, openFirstArticle, test } from "./support/signedIn.ts";

function title(index: number): string {
  const article = syntheticArticles[index];
  if (!article) throw new Error(`No synthetic article ${index}`);
  return article.title;
}

const articleHeading = (index: number) => ({ name: title(index), level: 2 });

test("shows one article at a time with its source", async ({ page }) => {
  await openFirstArticle(page);
  await expect(page.getByRole("heading", articleHeading(0))).toBeVisible();
  await expect(page.getByText("Example Science Blog")).toBeVisible();
  await expect(page.getByRole("heading", articleHeading(1))).toHaveCount(0);
  await expect(page.getByText(`${syntheticArticles.length} left`)).toBeVisible();
});

test("shows which site an article is from, in the list and when reading", async ({ page }) => {
  await page.goto("/");
  const row = page.getByRole("listitem").filter({ hasText: title(3) });
  await expect(row).toContainText("Hacker News · example.net");
  await row.getByRole("button").first().click();
  const article = page.getByRole("article", { name: title(3) });
  await expect(article.locator("header")).toContainText("Hacker News · example.net");
});

test("shows no site for mailing lists, or when the source is named after it", async ({ page }) => {
  const [first] = syntheticArticles;
  if (!first) throw new Error("No synthetic articles");
  await page.route("**/api/queue", (route) =>
    route.fulfill({
      json: {
        articles: [
          { ...first, id: 101, sourceTitle: "Example.com", url: "https://www.example.com/a" },
          { ...first, id: 102, sourceTitle: "A list", url: "https://lore.kernel.org/list/1/" },
        ],
      },
    }),
  );
  await page.goto("/");
  await expect(page.getByRole("listitem")).toHaveCount(2);
  await expect(page.getByTestId("article-site")).toHaveCount(0);
});

test("shows the model's predicted score on the article", async ({ page }) => {
  await openFirstArticle(page);
  await expect(page.getByRole("heading", articleHeading(0))).toBeVisible();
  await expect(page.getByRole("article").getByTestId("score")).toHaveText("92% match");
});

test("the buttons rate the article and advance", async ({ page }) => {
  await openFirstArticle(page);
  await page.getByRole("button", { name: "Like", exact: true }).click();
  await expect(page.getByRole("heading", articleHeading(1))).toBeVisible();
  await expect(page.getByRole("status")).toHaveText(`Liked and saved for later: ${title(0)}`);
  await page.getByRole("button", { name: "Don't like" }).click();
  await expect(page.getByRole("heading", articleHeading(2))).toBeVisible();
  await expect(page.getByRole("status")).toHaveText(`Disliked: ${title(1)}`);
});

test("love it rates the article as loved and advances", async ({ page }) => {
  const sent: unknown[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/api/feedback")) sent.push(request.postDataJSON());
  });
  await openFirstArticle(page);
  await page.getByRole("button", { name: "Love it" }).click();
  await expect(page.getByRole("heading", articleHeading(1))).toBeVisible();
  await expect(page.getByRole("status")).toHaveText(`Loved: ${title(0)}`);
  await page.keyboard.press("Shift+L");
  await expect(page.getByRole("heading", articleHeading(2))).toBeVisible();
  // The second request can still be on its way when the next article shows.
  await expect
    .poll(() => sent)
    .toEqual([
      { articleId: syntheticArticles[0]?.id, gesture: "love" },
      { articleId: syntheticArticles[1]?.id, gesture: "love" },
    ]);
});

test("shows an empty state when the queue is done", async ({ page }) => {
  await openFirstArticle(page);
  for (let left = syntheticArticles.length; left > 0; left--) {
    await expect(page.getByText(`${left} left`)).toBeVisible();
    await page.getByRole("button", { name: "Don't like" }).click();
  }
  await expect(page.getByRole("heading", { name: "All caught up" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Like", exact: true })).toHaveCount(0);
});

test("article HTML is sanitized", async ({ page }) => {
  await openFirstArticle(page);
  await page.getByRole("button", { name: "Don't like" }).click();
  await expect(page.getByRole("heading", articleHeading(1))).toBeVisible();
  const content = page.getByRole("article").getByTestId("article-content");
  await expect(content.getByText("Inline styles are dropped.")).toBeVisible();
  await expect(content.locator("img")).toHaveAttribute("referrerpolicy", "no-referrer");
  await expect(content.locator("script, [onerror], [style]")).toHaveCount(0);
  await page.waitForLoadState("networkidle");
  expect(await page.evaluate(() => "readerXss" in window)).toBe(false);
});

test("renders a direct image URL inline when contentHtml is null", async ({ page }) => {
  const onePixelPng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
    "base64",
  );
  await page.route("**/api/queue", (route) =>
    route.fulfill({
      json: {
        articles: [
          {
            id: 99,
            title: "Direct image post",
            sourceId: 1,
            sourceTitle: "Synthetic Image Feed",
            author: null,
            url: "https://example.com/diagram.png",
            publishedAt: "2026-12-18T10:00:00Z",
            rating: null,
            score: null,
            contentHtml: null,
          },
        ],
      },
    }),
  );
  await page.route("https://example.com/diagram.png", (route) =>
    route.fulfill({ body: onePixelPng, contentType: "image/png" }),
  );

  await openFirstArticle(page);
  const image = page.getByRole("article").getByTestId("article-content").locator("img");
  await expect(image).toBeVisible();
  await expect(image).toHaveAttribute("src", "https://example.com/diagram.png");
  await expect(image).toHaveAttribute("referrerpolicy", "no-referrer");
  await expect(image).toHaveJSProperty("complete", true);
  expect(await image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  await expect(page.getByText("No text in the feed")).toHaveCount(0);
});

test("falls back to the empty-feed message when a direct image URL fails to load", async ({
  page,
}) => {
  await page.route("**/api/queue", (route) =>
    route.fulfill({
      json: {
        articles: [
          {
            id: 100,
            title: "Broken image post",
            sourceId: 1,
            sourceTitle: "Synthetic Image Feed",
            author: null,
            url: "https://example.com/broken.png",
            publishedAt: "2026-12-18T10:00:00Z",
            rating: null,
            score: null,
            contentHtml: null,
          },
        ],
      },
    }),
  );
  await page.route("https://example.com/broken.png", (route) => route.fulfill({ status: 404 }));

  await openFirstArticle(page);
  await expect(page.getByText("No text in the feed. Open the original to read it.")).toBeVisible();
  await expect(page.getByRole("article").getByTestId("article-content").locator("img")).toHaveCount(
    0,
  );
});

test("prefers contentHtml over a direct image article URL", async ({ page }) => {
  await page.route("**/api/queue", (route) =>
    route.fulfill({
      json: {
        articles: [
          {
            id: 101,
            title: "Image URL with article text",
            sourceId: 1,
            sourceTitle: "Synthetic Image Feed",
            author: null,
            url: "https://example.com/ignored.png",
            publishedAt: "2026-12-18T10:00:00Z",
            rating: null,
            score: null,
            contentHtml: "<p>Existing article body wins.</p>",
          },
        ],
      },
    }),
  );

  await openFirstArticle(page);
  const content = page.getByRole("article").getByTestId("article-content");
  await expect(content.getByText("Existing article body wins.")).toBeVisible();
  await expect(content.locator("img")).toHaveCount(0);
});

test("strips inline sponsored blocks and ad embeds from article HTML", async ({ page }) => {
  await page.route("**/api/queue", (route) =>
    route.fulfill({
      json: {
        articles: [
          {
            id: 201,
            title: "Essay with inline ad",
            sourceId: 1,
            sourceTitle: "Synthetic Newsletter",
            author: "Alex Example",
            url: "https://example.com/essay",
            publishedAt: "2026-12-18T10:00:00Z",
            rating: null,
            score: null,
            contentHtml: [
              "<p>Real intro paragraph.</p>",
              "<div><hr></div>",
              "<h3>Try Example Tool (sponsored).</h3>",
              '<figure><img src="https://example.com/ad.png" alt=""></figure>',
              "<p>Promo copy.</p>",
              '<p><a href="https://example.com/try">Try now</a></p>',
              "<div><hr></div>",
              '<div class="sponsorship-campaign-embed" data-component-name="SponsorshipCampaignToDOM"><p>Sponsor widget</p></div>',
              "<h2>Conclusion</h2>",
              "<p>Real closing paragraph.</p>",
            ].join(""),
          },
        ],
      },
    }),
  );

  await openFirstArticle(page);
  const content = page.getByRole("article").getByTestId("article-content");
  await expect(content.getByText("Real intro paragraph.")).toBeVisible();
  await expect(content.getByRole("heading", { name: "Conclusion", level: 2 })).toBeVisible();
  await expect(content.getByText("Real closing paragraph.")).toBeVisible();
  await expect(content.getByText("Try Example Tool")).toHaveCount(0);
  await expect(content.getByText("Promo copy.")).toHaveCount(0);
  await expect(content.getByRole("link", { name: "Try now" })).toHaveCount(0);
  await expect(content.locator("img")).toHaveCount(0);
  await expect(content.getByText("Sponsor widget")).toHaveCount(0);
});

test("signing out leaves the reading view", async ({ page }) => {
  await page.route("**/api/auth/logout", (route) => route.fulfill({ json: { ok: true } }));
  await openFirstArticle(page);
  await expect(page.getByRole("button", { name: "Sign out e2e-user" })).toBeHidden();
  await page.getByRole("button", { name: "Menu" }).click();
  await page
    .getByRole("dialog", { name: "Navigation" })
    .getByRole("button", { name: "Sign out e2e-user" })
    .click();
  await expect(page.getByRole("link", { name: "Sign in with GitHub" })).toBeVisible();
  await expect(page.getByRole("article")).toHaveCount(0);
});
