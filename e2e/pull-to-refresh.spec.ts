import type { Page } from "@playwright/test";
import { syntheticArticles } from "../src/web/syntheticArticles.ts";
import { touchPath } from "./support/drag.ts";
import { expect, openFirstArticle, test } from "./support/signedIn.ts";

/**
 * Pulls down on the middle of the current view, and returns how far that
 * scrolled the page itself. Headless Chromium has no pull-to-refresh, but the
 * browser only offers it when a pull passes from the list on to the page. So
 * the page is made taller and scrolled down a little, to show such a pull.
 */
async function pagePulledBy(page: Page, hasTouch: boolean) {
  await page.evaluate(() => {
    document.body.style.paddingBottom = "300px";
    window.scrollTo(0, 200);
  });
  const box = await page.getByRole("main").boundingBox();
  if (!box) throw new Error("No view on screen");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  if (hasTouch) {
    await touchPath(
      page,
      Array.from({ length: 16 }, (_, i) => ({ x, y: y + i * 10 })),
      { holdMs: 150 },
    );
  } else {
    await page.mouse.move(x, y);
    await page.mouse.wheel(0, -150);
  }
  await page.waitForTimeout(300);
  return 200 - (await page.evaluate(() => window.scrollY));
}

test("pulling down on the queue reaches the page, so it can refresh", async ({
  page,
  hasTouch,
}) => {
  await page.goto("/");
  await expect(page.getByRole("listitem").first()).toBeVisible();
  expect(await pagePulledBy(page, hasTouch)).toBeGreaterThan(50);
});

for (const view of ["Reading list", "History", "Loved"]) {
  test(`pulling down on ${view} reaches the page, so it can refresh`, async ({
    page,
    hasTouch,
  }) => {
    await openFirstArticle(page);
    await page
      .getByRole("button", { name: view === "Loved" ? "Love it" : "Like", exact: true })
      .click();
    await expect(page.getByText(`${syntheticArticles.length - 1} left`)).toBeVisible();
    await page.getByRole("button", { name: "Menu" }).click();
    const menu = page.getByRole("dialog", { name: "Navigation" });
    await menu.getByRole("button", { name: view }).click();
    await expect(page.getByRole("listitem")).toHaveCount(1);
    expect(await pagePulledBy(page, hasTouch)).toBeGreaterThan(50);
  });
}

test("pulling down in an article does not reach the page", async ({ page, hasTouch }) => {
  await openFirstArticle(page);
  await expect(page.getByRole("article")).toBeVisible();
  expect(await pagePulledBy(page, hasTouch)).toBe(0);
});

test("pulling down in an article opened from History does not reach the page", async ({
  page,
  hasTouch,
}) => {
  await openFirstArticle(page);
  await page.getByRole("button", { name: "Like", exact: true }).click();
  await expect(page.getByText(`${syntheticArticles.length - 1} left`)).toBeVisible();
  await page.getByRole("button", { name: "Menu" }).click();
  const menu = page.getByRole("dialog", { name: "Navigation" });
  await menu.getByRole("button", { name: "History" }).click();
  await page.getByRole("listitem").getByRole("button").click();
  await expect(page.getByRole("listitem")).toHaveCount(0);
  await expect(page.getByRole("article")).toBeVisible();
  expect(await pagePulledBy(page, hasTouch)).toBe(0);
});
