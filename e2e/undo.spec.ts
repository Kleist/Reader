import { syntheticArticles } from "../src/web/syntheticArticles.ts";
import { expect, test } from "./support/signedIn.ts";

const [first, second, third] = syntheticArticles;
if (!first || !second || !third) throw new Error("Need three synthetic articles");

const heading = (name: string) => ({ name, level: 2 });
const total = syntheticArticles.length;

test("Undo brings the last rated article back, also after a reload", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", heading(first.title))).toBeVisible();
  const undo = page.getByRole("button", { name: "Undo" });
  await expect(undo).toHaveCount(0);

  await page.getByRole("button", { name: "Like", exact: true }).click();
  await expect(page.getByRole("heading", heading(second.title))).toBeVisible();
  await undo.click();
  await expect(page.getByRole("heading", heading(first.title))).toBeVisible();
  await expect(page.getByRole("status")).toHaveText(`Undone: ${first.title}`);
  await expect(page.getByText(`${total} left`)).toBeVisible();
  await expect(undo).toHaveCount(0);

  // The server was told too: the article is still unrated after a reload.
  await page.reload();
  await expect(page.getByRole("heading", heading(first.title))).toBeVisible();
  await expect(page.getByText(`${total} left`)).toBeVisible();
});

test("u steps back through several ratings, newest first", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await expect(page.getByRole("heading", heading(first.title))).toBeVisible();
  await page.keyboard.press("l");
  await expect(page.getByRole("heading", heading(second.title))).toBeVisible();
  await page.keyboard.press("h");
  await expect(page.getByRole("heading", heading(third.title))).toBeVisible();

  await page.keyboard.press("u");
  await expect(page.getByRole("heading", heading(second.title))).toBeVisible();
  await page.keyboard.press("u");
  await expect(page.getByRole("heading", heading(first.title))).toBeVisible();
  await expect(page.getByText(`${total} left`)).toBeVisible();
  // Nothing left to undo: u does nothing.
  await page.keyboard.press("u");
  await expect(page.getByRole("heading", heading(first.title))).toBeVisible();

  // An undone article can be rated again.
  await page.keyboard.press("h");
  await expect(page.getByRole("heading", heading(second.title))).toBeVisible();
  await expect(page.getByRole("status")).toHaveText(`Disliked: ${first.title}`);
});

test("undo during a swipe's animation calls the card back unsent", async ({ page }) => {
  const posts: string[] = [];
  page.on("request", (r) => r.method() === "POST" && posts.push(new URL(r.url()).pathname));
  await page.goto("/");
  await expect(page.getByRole("heading", heading(first.title))).toBeVisible();
  await page.keyboard.press("l");
  await page.keyboard.press("u");
  await expect(page.getByRole("status")).toHaveText(`Undone: ${first.title}`);
  await page.waitForTimeout(500);
  // Back on screen, not just in the DOM, and still rateable.
  await expect(page.getByRole("heading", heading(first.title))).toBeInViewport();
  await expect(page.getByRole("article")).toHaveCSS("transform", "matrix(1, 0, 0, 1, 0, 0)");
  await expect(page.getByText(`${total} left`)).toBeVisible();
  expect(posts).toEqual([]);
  await page.keyboard.press("h");
  await expect(page.getByRole("heading", heading(second.title))).toBeInViewport();
  await expect(page.getByRole("status")).toHaveText(`Disliked: ${first.title}`);
});

test("a rating given right after an undo reaches the server after it", async ({ page }) => {
  // Slow responses, the undo slowest, so requests sent side by side would land out of order.
  const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  await page.route("**/api/feedback", async (route) => {
    await delay(300);
    await route.fallback();
  });
  await page.route("**/api/feedback/undo", async (route) => {
    await delay(600);
    await route.fallback();
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await expect(page.getByRole("heading", heading(first.title))).toBeVisible();
  await page.keyboard.press("l");
  await expect(page.getByRole("heading", heading(second.title))).toBeVisible();
  await page.keyboard.press("u");
  await expect(page.getByRole("heading", heading(first.title))).toBeVisible();
  await page.keyboard.press("h");
  await expect(page.getByRole("heading", heading(second.title))).toBeVisible();

  // Once everything has landed, the server agrees the article is rated.
  await page.waitForTimeout(2000);
  await page.reload();
  await expect(page.getByRole("heading", heading(second.title))).toBeVisible();
  await expect(page.getByText(`${total - 1} left`)).toBeVisible();
});
