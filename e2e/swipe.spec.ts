import { syntheticArticles } from "../src/web/syntheticArticles.ts";
import { dragCard } from "./support/drag.ts";
import { expect, openFirstArticle, test } from "./support/signedIn.ts";

const [first, second, third] = syntheticArticles;
if (!first || !second || !third) throw new Error("Need three synthetic articles");

const heading = (name: string) => ({ name, level: 2 });

test("swiping right likes the article", async ({ page, hasTouch }) => {
  await openFirstArticle(page);
  await expect(page.getByRole("heading", heading(first.title))).toBeVisible();
  await dragCard(page, hasTouch, { dx: 180 });
  await expect(page.getByRole("heading", heading(second.title))).toBeVisible();
  await expect(page.getByRole("status")).toHaveText(`Liked and saved for later: ${first.title}`);
});

test("swiping left dislikes the article", async ({ page, hasTouch }) => {
  await openFirstArticle(page);
  await expect(page.getByRole("heading", heading(first.title))).toBeVisible();
  await dragCard(page, hasTouch, { dx: -180 });
  await expect(page.getByRole("heading", heading(second.title))).toBeVisible();
  await expect(page.getByRole("status")).toHaveText(`Disliked: ${first.title}`);
  await dragCard(page, hasTouch, { dx: -180 });
  await expect(page.getByRole("heading", heading(third.title))).toBeVisible();
});

test("a short, slow drag snaps the card back", async ({ page, hasTouch }) => {
  await openFirstArticle(page);
  await expect(page.getByRole("heading", heading(first.title))).toBeVisible();
  await dragCard(page, hasTouch, { dx: 80, holdMs: 200 });
  await expect(page.getByRole("article")).toHaveCSS("transform", "matrix(1, 0, 0, 1, 0, 0)");
  await expect(page.getByRole("heading", heading(first.title))).toBeVisible();
  await expect(page.getByText(`${syntheticArticles.length} left`)).toBeVisible();
});

test("a mostly vertical drag is not a swipe", async ({ page, hasTouch }) => {
  await openFirstArticle(page);
  await expect(page.getByRole("heading", heading(first.title))).toBeVisible();
  await dragCard(page, hasTouch, { dx: 30, dy: -300 });
  if (hasTouch) {
    // A mouse drag does not scroll, but a finger does.
    const scroller = page.getByRole("article").locator(":scope > div").last();
    await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(100);
  }
  await expect(page.getByRole("article")).toHaveCSS("transform", "matrix(1, 0, 0, 1, 0, 0)");
  await expect(page.getByRole("heading", heading(first.title))).toBeVisible();
  await expect(page.getByText(`${syntheticArticles.length} left`)).toBeVisible();
});

test("reduced motion swipes without animating", async ({ page, hasTouch }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openFirstArticle(page);
  await expect(page.getByRole("heading", heading(first.title))).toBeVisible();
  await dragCard(page, hasTouch, { dx: 80, holdMs: 200 });
  await expect(page.getByRole("article")).toHaveCSS("transition-duration", "0s");
  await dragCard(page, hasTouch, { dx: 180 });
  await expect(page.getByRole("heading", heading(second.title))).toBeVisible();
});

test("a fast drag that pauses before release snaps the card back", async ({ page, hasTouch }) => {
  await openFirstArticle(page);
  await expect(page.getByRole("heading", heading(first.title))).toBeVisible();
  // 80px in about 50ms is a fling, unless the finger stops before lifting.
  await dragCard(page, hasTouch, { dx: 80, steps: 3, holdMs: 300 });
  await expect(page.getByRole("article")).toHaveCSS("transform", "matrix(1, 0, 0, 1, 0, 0)");
  await expect(page.getByText(`${syntheticArticles.length} left`)).toBeVisible();
});

test("dragging sideways on a wide code block scrolls it instead of swiping", async ({
  page,
  hasTouch,
}) => {
  await openFirstArticle(page);
  for (let left = syntheticArticles.length; left > syntheticArticles.length - 3; left--) {
    await expect(page.getByText(`${left} left`)).toBeVisible();
    await page.getByRole("button", { name: "Don't like" }).click();
  }
  const code = page.getByRole("article").locator("pre");
  await expect(code).toBeVisible();
  const box = await code.boundingBox();
  if (!box) throw new Error("No code block on screen");
  const left = syntheticArticles.length - 3;
  await dragCard(page, hasTouch, { dx: -180, from: { x: box.x + box.width - 20, y: box.y + 20 } });
  if (hasTouch) await expect.poll(() => code.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
  await expect(page.getByRole("article")).toHaveCSS("transform", "matrix(1, 0, 0, 1, 0, 0)");
  await expect(page.getByText(`${left} left`)).toBeVisible();
});

test("swiping still works when an element inside the article overflows sideways", async ({
  page,
  hasTouch,
}) => {
  await openFirstArticle(page);
  await expect(page.getByRole("heading", heading(first.title))).toBeVisible();
  // Simulate a wide un-wrapped element (e.g. a math equation or table) overflowing the scroller.
  await page
    .getByRole("article")
    .getByTestId("article-content")
    .evaluate((el) => {
      const wide = document.createElement("div");
      wide.style.width = "2000px";
      wide.style.height = "10px";
      el.append(wide);
    });
  await dragCard(page, hasTouch, { dx: 180 });
  await expect(page.getByRole("heading", heading(second.title))).toBeVisible();
  await expect(page.getByRole("status")).toHaveText(`Liked and saved for later: ${first.title}`);
});
