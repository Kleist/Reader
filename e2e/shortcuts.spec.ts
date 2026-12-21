import { syntheticArticles } from "../src/web/syntheticArticles.ts";
import { expect, openFirstArticle, test } from "./support/signedIn.ts";

const [first, second, third] = syntheticArticles;
if (!first || !second || !third) throw new Error("Need three synthetic articles");

const heading = (name: string) => ({ name, level: 2 });

test("arrow keys and h/l rate the article", async ({ page }) => {
  await openFirstArticle(page);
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
  await openFirstArticle(page);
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
  await openFirstArticle(page);
  await expect(page.getByTestId("shortcut-hint")).toBeVisible({ visible: !hasTouch });
  await expect(page.getByTestId("shortcut-hint")).toHaveText("Press ? for keyboard shortcuts");
});

test("? opens the shortcut help, and it closes with Escape or ? again", async ({ page }) => {
  await openFirstArticle(page);
  await expect(page.getByRole("heading", heading(first.title))).toBeVisible();
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await page.keyboard.press("?");
  await expect(help).toBeVisible();
  await expect(help.getByText("Like and save for later")).toBeVisible();
  await expect(help.getByText("Scroll up a page")).toBeVisible();
  // Keys go to the help while it is open, so they don't rate the article behind it.
  await page.keyboard.press("l");
  await expect(page.getByText(`${syntheticArticles.length} left`)).toBeVisible();
  // Clicking the help's text moves focus out of it, and keys still must not reach the article.
  await help.getByRole("heading", { name: "Keyboard shortcuts" }).click();
  await page.keyboard.press("l");
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByText(`${syntheticArticles.length} left`)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(help).toBeHidden();
  await page.keyboard.press("?");
  await expect(help).toBeVisible();
  await page.keyboard.press("?");
  await expect(help).toBeHidden();
  await page.keyboard.press("l");
  await expect(page.getByRole("heading", heading(second.title))).toBeVisible();
});

test("the ? button opens the shortcut help on devices with a mouse", async ({ page, hasTouch }) => {
  await openFirstArticle(page);
  const button = page.getByRole("button", { name: "Keyboard shortcuts" });
  await expect(button).toBeVisible({ visible: !hasTouch });
  if (hasTouch) return;
  await button.click();
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(help).toBeVisible();
  await help.getByRole("button", { name: "Close" }).click();
  await expect(help).toBeHidden();
});
