import type { Page } from "@playwright/test";
import { syntheticArticles } from "../src/web/syntheticArticles.ts";
import { dragRow } from "./support/drag.ts";
import { expect, openFirstArticle, test } from "./support/signedIn.ts";

const [first, second, third] = syntheticArticles;
if (!first || !second || !third) throw new Error("Need three synthetic articles");

const filter = (page: Page) => page.getByRole("combobox", { name: "Filter by source" });

async function openView(page: Page, name: string) {
  await page.getByRole("button", { name: "Menu" }).click();
  await page
    .getByRole("dialog", { name: "Navigation" })
    .getByRole("button", { name, exact: true })
    .click();
  await expect(page.getByRole("heading", { name, level: 2 })).toBeVisible();
}

test("filters the queue by source, and rating stays within it", async ({ page }) => {
  await page.goto("/");
  const rows = page.getByRole("listitem");
  await expect(rows).toHaveCount(syntheticArticles.length);

  await filter(page).selectOption(String(second.sourceId));
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText(second.title);
  await expect(page.getByText("1 left")).toBeVisible();

  await rows.getByRole("button").click();
  await page.getByRole("button", { name: "Don't like" }).click();
  await expect(page.getByText("No more articles from this source in the queue.")).toBeVisible();

  await filter(page).selectOption("");
  await expect(rows).toHaveCount(syntheticArticles.length - 1);
  await expect(rows.first()).toContainText(first.title);
});

test("a rating can be undone after the filter has changed", async ({ page, hasTouch }) => {
  await page.goto("/");
  const rows = page.getByRole("listitem");
  await dragRow(page, hasTouch, rows.first(), -180);
  await expect(rows).toHaveCount(syntheticArticles.length - 1);

  await filter(page).selectOption(String(second.sourceId));
  await expect(rows).toHaveCount(1);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText(first.title);
});

test("a new filter waits for an undo on its way to the server", async ({ page, hasTouch }) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/feedback/undo", async (route) => {
    await held;
    await route.fallback();
  });
  await page.goto("/");
  const rows = page.getByRole("listitem");
  await dragRow(page, hasTouch, rows.first(), -180);
  await expect(rows).toHaveCount(syntheticArticles.length - 1);
  await filter(page).selectOption(String(second.sourceId));
  await expect(rows).toHaveCount(1);

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(rows).toHaveCount(2);
  await filter(page).selectOption("");
  await expect(page.getByText("Loading…")).toBeVisible();
  release();
  await expect(rows).toHaveCount(syntheticArticles.length);
});

test("a slow answer for the previous filter does not replace the current one", async ({ page }) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.goto("/");
  const rows = page.getByRole("listitem");
  await expect(rows).toHaveCount(syntheticArticles.length);
  await page.route(`**/api/queue?source=${second.sourceId}`, async (route) => {
    await held;
    await route.fallback();
  });

  await filter(page).selectOption(String(second.sourceId));
  await filter(page).selectOption(String(third.sourceId));
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText(third.title);
  const late = page.waitForResponse(`**/api/queue?source=${second.sourceId}`);
  release();
  await late;
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText(third.title);
});

test("filters the reading list, History and Loved, each view on its own", async ({ page }) => {
  await openFirstArticle(page);
  await page.getByRole("button", { name: "Like", exact: true }).click();
  await expect(page.getByRole("heading", { name: second.title, level: 2 })).toBeVisible();
  await page.getByRole("button", { name: "Like", exact: true }).click();
  await expect(page.getByRole("heading", { name: third.title, level: 2 })).toBeVisible();
  await page.getByRole("button", { name: "Love it" }).click();

  const rows = page.getByRole("listitem");
  await openView(page, "Reading list");
  await expect(rows).toHaveCount(2);
  await filter(page).selectOption(String(second.sourceId));
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText(second.title);
  await filter(page).selectOption(String(third.sourceId));
  await expect(page.getByText("Nothing saved from this source")).toBeVisible();

  await openView(page, "History");
  await expect(rows).toHaveCount(3);
  await filter(page).selectOption(String(first.sourceId));
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText(first.title);

  await openView(page, "Loved");
  await expect(rows).toHaveCount(1);
  await filter(page).selectOption(String(first.sourceId));
  await expect(page.getByText("Nothing loved from this source.")).toBeVisible();

  // The reading list still has the filter it was left with.
  await openView(page, "Reading list");
  await expect(filter(page).locator("option:checked")).toContainText(third.sourceTitle);
});

test("the picker counts each source's articles in the view, and follows ratings", async ({
  page,
  hasTouch,
}) => {
  await page.goto("/");
  const options = filter(page).locator("option");
  const total = syntheticArticles.length;
  await expect(options).toHaveText([
    `All sources (${total})`,
    ...syntheticArticles.map((article) => `${article.sourceTitle} (1)`),
  ]);

  const rows = page.getByRole("listitem");
  await dragRow(page, hasTouch, rows.first(), 180);
  await expect(options.nth(0)).toHaveText(`All sources (${total - 1})`);
  await expect(options.nth(1)).toHaveText(`${first.sourceTitle} (0)`);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(options.nth(1)).toHaveText(`${first.sourceTitle} (1)`);
  await dragRow(page, hasTouch, rows.first(), 180);
  await expect(options.nth(1)).toHaveText(`${first.sourceTitle} (0)`);

  // The reading list has its own counts, which follow its own ratings.
  await openView(page, "Reading list");
  await expect(options.nth(0)).toHaveText("All sources (1)");
  await expect(options.nth(1)).toHaveText(`${first.sourceTitle} (1)`);
  await dragRow(page, hasTouch, rows.first(), 180);
  await expect(options.nth(0)).toHaveText("All sources (0)");
  await openView(page, "History");
  await expect(options.nth(0)).toHaveText("All sources (1)");
});

test("the picker works without counts", async ({ page }) => {
  await page.route("**/api/source-counts?*", (route) => route.fulfill({ status: 500, json: {} }));
  await page.goto("/");
  await filter(page).selectOption({ label: second.sourceTitle });
  await expect(page.getByRole("listitem")).toHaveCount(1);
});

test("counts again when the filter changes, and drops old counts if that fails", async ({
  page,
}) => {
  let answer: object | null = { counts: [{ sourceId: second.sourceId, count: 3 }], total: 3 };
  await page.route("**/api/source-counts?*", (route) =>
    answer ? route.fulfill({ json: answer }) : route.fulfill({ status: 500, json: {} }),
  );
  await page.goto("/");
  const option = filter(page).locator(`option[value="${second.sourceId}"]`);
  await expect(option).toHaveText(`${second.sourceTitle} (3)`);

  // Articles have arrived since the page was opened.
  answer = { counts: [{ sourceId: second.sourceId, count: 8 }], total: 8 };
  await filter(page).selectOption(String(second.sourceId));
  await expect(option).toHaveText(`${second.sourceTitle} (8)`);

  answer = null;
  await filter(page).selectOption("");
  await expect(option).toHaveText(second.sourceTitle);
});
