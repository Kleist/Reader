import type { Page } from "@playwright/test";
import { syntheticArticles } from "../src/web/syntheticArticles.ts";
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
