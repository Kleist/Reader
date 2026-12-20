import type { Page } from "@playwright/test";
import { syntheticArticles } from "../src/web/syntheticArticles.ts";
import { dragCard } from "./support/drag.ts";
import { expect, test } from "./support/signedIn.ts";

const [first, second, third] = syntheticArticles;
if (!first || !second || !third) throw new Error("Need three synthetic articles");

const heading = (name: string) => ({ name, level: 2 });
const scroller = (page: Page) => page.getByRole("article").locator(":scope > div").last();

test("scrolling to the end marks the article read and advances", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", heading(first.title))).toBeVisible();
  await scroller(page).evaluate((el) => el.scrollTo({ top: el.scrollHeight / 2 }));
  await expect(page.getByRole("heading", heading(first.title))).toBeVisible();
  await scroller(page).evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
  await expect(page.getByRole("heading", heading(second.title))).toBeVisible();
  await expect(page.getByRole("status")).toHaveText(`Read and liked: ${first.title}`);
  await expect(page.getByText(`${syntheticArticles.length - 1} left`)).toBeVisible();
  // The next article starts at the top and is not rated by the same scroll.
  expect(await scroller(page).evaluate((el) => el.scrollTop)).toBe(0);
});

test("a short article is rated only once scrolled to its end", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await expect(page.getByRole("heading", heading(first.title))).toBeVisible();
  await page.keyboard.press("h");
  await expect(page.getByRole("heading", heading(second.title))).toBeVisible();
  await page.keyboard.press("h");
  await expect(page.getByRole("heading", heading(third.title))).toBeVisible();
  await page.waitForTimeout(300);
  await expect(page.getByRole("heading", heading(third.title))).toBeVisible();
  await page.keyboard.press(" ");
  await expect(page.getByRole("status")).toHaveText(`Read and liked: ${third.title}`);
});

test("scrolling to the end by finger or mouse wheel marks the article read", async ({
  page,
  hasTouch,
}) => {
  await page.goto("/");
  await expect(page.getByRole("heading", heading(first.title))).toBeVisible();
  const box = await page.getByRole("article").boundingBox();
  if (!box) throw new Error("No article on screen");
  const x = box.x + box.width / 2;
  // Real input rather than scrollTo, so the browser's own scrolling fires the scroll events.
  await expect(async () => {
    if (hasTouch) {
      await dragCard(page, hasTouch, { dx: 0, dy: -box.height * 0.6, holdMs: 50 });
    } else {
      await page.mouse.move(x, box.y + box.height / 2);
      await page.mouse.wheel(0, box.height);
    }
    await expect(page.getByRole("heading", heading(second.title))).toBeVisible({ timeout: 500 });
  }).toPass({ timeout: 15_000 });
  await expect(page.getByRole("status")).toHaveText(`Read and liked: ${first.title}`);
});
