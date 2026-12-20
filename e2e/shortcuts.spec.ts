import { syntheticArticles } from "../src/web/syntheticArticles.ts";
import { expect, test } from "./support/signedIn.ts";

const [first, second, third] = syntheticArticles;
if (!first || !second || !third) throw new Error("Need three synthetic articles");

const heading = (name: string) => ({ name, level: 2 });

test("arrow keys and h/l rate the article", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", heading(first.title))).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("heading", heading(second.title))).toBeVisible();
  await expect(page.getByRole("status")).toHaveText(`Liked and saved for later: ${first.title}`);
  await page.keyboard.press("h");
  await expect(page.getByRole("heading", heading(third.title))).toBeVisible();
  await expect(page.getByRole("status")).toHaveText(`Disliked: ${second.title}`);
});

test("j, k and space scroll the article", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await expect(page.getByRole("heading", heading(first.title))).toBeVisible();
  const scroller = page.getByRole("article").locator(":scope > div").last();
  const scrollTop = () => scroller.evaluate((el) => el.scrollTop);
  await page.keyboard.press("j");
  await expect.poll(scrollTop).toBeGreaterThan(0);
  const afterJ = await scrollTop();
  await page.keyboard.press(" ");
  await expect.poll(scrollTop).toBeGreaterThan(afterJ);
  await page.keyboard.press("k");
  await page.keyboard.press("Shift+ ");
  await expect.poll(scrollTop).toBeLessThan(afterJ);
});

test("shows the shortcuts on devices with a mouse", async ({ page, hasTouch }) => {
  await page.goto("/");
  await expect(page.getByTestId("shortcut-hint")).toBeVisible({ visible: !hasTouch });
});
