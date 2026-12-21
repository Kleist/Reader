import type { Page } from "@playwright/test";
import { syntheticArticles } from "../src/web/syntheticArticles.ts";
import { dragCard, touchPath } from "./support/drag.ts";
import { expect, openFirstArticle, test } from "./support/signedIn.ts";

const [first, second, third] = syntheticArticles;
if (!first || !second || !third) throw new Error("Need three synthetic articles");

const heading = (name: string) => ({ name, level: 2 });
const scroller = (page: Page) => page.getByRole("article").locator(":scope > div").last();
const meter = (page: Page) => page.getByRole("progressbar", { name: "Mark as read" });

async function scrollToEnd(page: Page) {
  await scroller(page).evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
}

/** Waits for scroll momentum to be over, so wheel movement counts as a pull. */
const settle = (page: Page) => page.waitForTimeout(500);

test("reaching the end alone does not mark the article read", async ({ page }) => {
  await openFirstArticle(page);
  await expect(page.getByRole("heading", heading(first.title))).toBeVisible();
  await scrollToEnd(page);
  await expect(page.getByText("Pull up past the end to mark as read")).toBeVisible();
  await page.waitForTimeout(300);
  await expect(page.getByRole("heading", heading(first.title))).toBeVisible();
  await expect(page.getByText(`${syntheticArticles.length} left`)).toBeVisible();
});

test("pulling past the end by finger or mouse wheel marks the article read", async ({
  page,
  hasTouch,
}) => {
  await openFirstArticle(page);
  await expect(page.getByRole("heading", heading(first.title))).toBeVisible();
  const box = await page.getByRole("article").boundingBox();
  if (!box) throw new Error("No article on screen");
  if (hasTouch) {
    await scrollToEnd(page);
    // A short pull that lets go springs back.
    await dragCard(page, hasTouch, { dx: 0, dy: -100, holdMs: 50 });
    await expect(meter(page)).toHaveAttribute("aria-valuenow", "0");
    await expect(page.getByRole("heading", heading(first.title))).toBeVisible();
    await page.waitForTimeout(500);
    await dragCard(page, hasTouch, { dx: 0, dy: -260, holdMs: 150 });
  } else {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    // A long scroll that runs into the end is not enough...
    await page.mouse.wheel(0, 20_000);
    await expect(page.getByText("Pull up past the end to mark as read")).toBeInViewport();
    await settle(page);
    await expect(page.getByRole("heading", heading(first.title))).toBeVisible();
    // ...but a few more deliberate notches are.
    await page.mouse.wheel(0, 100);
    await expect(meter(page)).not.toHaveAttribute("aria-valuenow", "0");
    for (const _ of [1, 2, 3]) await page.mouse.wheel(0, 100);
  }
  await expect(page.getByRole("heading", heading(second.title))).toBeVisible();
  await expect(page.getByRole("status")).toHaveText(`Read and liked: ${first.title}`);
  await expect(page.getByText(`${syntheticArticles.length - 1} left`)).toBeVisible();
  // The next article starts at the top and is not rated by the same pull.
  expect(await scroller(page).evaluate((el) => el.scrollTop)).toBe(0);
});

test("j three times past the end marks the article read", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openFirstArticle(page);
  await expect(page.getByRole("heading", heading(first.title))).toBeVisible();
  await scrollToEnd(page);
  await expect(page.getByText("Pull up past the end to mark as read")).toBeInViewport();
  await page.keyboard.press("j");
  await page.keyboard.press("j");
  await expect(page.getByRole("heading", heading(first.title))).toBeVisible();
  await page.keyboard.press("j");
  await expect(page.getByRole("status")).toHaveText(`Read and liked: ${first.title}`);
});

test("space past the end of a short article marks it read", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openFirstArticle(page);
  await expect(page.getByRole("heading", heading(first.title))).toBeVisible();
  await page.keyboard.press("h");
  await expect(page.getByRole("heading", heading(second.title))).toBeVisible();
  await page.keyboard.press("h");
  await expect(page.getByRole("heading", heading(third.title))).toBeVisible();
  await page.keyboard.press(" ");
  await expect(page.getByText("Pull up past the end to mark as read")).toBeInViewport();
  await expect(page.getByRole("heading", heading(third.title))).toBeVisible();
  await page.keyboard.press(" ");
  await expect(meter(page)).not.toHaveAttribute("aria-valuenow", "0");
  await page.keyboard.press(" ");
  await expect(page.getByRole("status")).toHaveText(`Read and liked: ${third.title}`);
});

test("accidents past the end don't mark the article read", async ({ page, hasTouch }) => {
  await openFirstArticle(page);
  await expect(page.getByRole("heading", heading(first.title))).toBeVisible();
  const box = await page.getByRole("article").boundingBox();
  if (!box) throw new Error("No article on screen");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const unrated = async () => {
    await page.waitForTimeout(300);
    await expect(page.getByText(`${syntheticArticles.length} left`)).toBeVisible();
  };

  if (hasTouch) {
    await scrollToEnd(page);
    await page.waitForTimeout(500);
    // A quick flick, however long.
    await dragCard(page, hasTouch, { dx: 0, dy: -300, steps: 3 });
    await unrated();
    // A swipe that starts sideways, drifts up and is brought back to the middle.
    const path = [{ x, y }];
    for (let i = 1; i <= 6; i++) path.push({ x: x - i * 15, y });
    for (let i = 1; i <= 16; i++) path.push({ x: x - 90, y: y - i * 16 });
    for (let i = 1; i <= 6; i++) path.push({ x: x - 90 + i * 15, y: y - 256 });
    await touchPath(page, path);
    await unrated();
    await expect(page.getByRole("article")).toHaveCSS("transform", "matrix(1, 0, 0, 1, 0, 0)");
    // A full pull that the system takes away (notification shade, back gesture).
    const pull = [{ x, y }];
    for (let i = 1; i <= 16; i++) pull.push({ x, y: y - i * 16 });
    await touchPath(page, pull, { holdMs: 150, cancel: true });
    await unrated();
    return;
  }

  // Trackpad momentum that runs into the end and keeps going.
  await page.mouse.move(x, y);
  for (let i = 0; i < 120; i++) {
    await page.mouse.wheel(0, 120);
    await page.waitForTimeout(16);
  }
  await expect(page.getByText("Pull up past the end to mark as read")).toBeInViewport();
  await unrated();
  // Pinch zoom on a trackpad, which browsers send as ctrl + wheel.
  await page.waitForTimeout(300);
  await page.keyboard.down("Control");
  for (let i = 0; i < 6; i++) await page.mouse.wheel(0, 100);
  await page.keyboard.up("Control");
  await unrated();
  // Holding space down: only the first press counts towards the pull.
  await page.keyboard.down(" ");
  for (let i = 0; i < 10; i++) {
    await page.waitForTimeout(30);
    await page.keyboard.down(" ");
  }
  await page.keyboard.up(" ");
  await unrated();
});
