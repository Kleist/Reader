import type { Page } from "@playwright/test";
import type { Quality } from "../src/shared/quality.ts";
import { expect, test } from "./support/signedIn.ts";

const quality: Quality = {
  total: 230,
  liked: 90,
  ordering: { rate: 0.784, margin: 0.061 },
  bands: [
    { from: 80, total: 50, liked: 40 },
    { from: 60, total: 60, liked: 30 },
    { from: 40, total: 60, liked: 15 },
    { from: 20, total: 60, liked: 5 },
    { from: 0, total: 0, liked: 0 },
  ],
  periods: [
    {
      from: "2026-12-10T12:00:00Z",
      to: "2026-12-14T12:00:00Z",
      total: 100,
      ordering: { rate: 0.82, margin: 0.09 },
    },
    { from: "2026-12-05T12:00:00Z", to: "2026-12-10T11:00:00Z", total: 100, ordering: null },
  ],
};

async function openQuality(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Menu" }).click();
  await page
    .getByRole("dialog", { name: "Navigation" })
    .getByRole("button", { name: "Match quality" })
    .click();
}

test("Match quality shows how well the scores predicted the ratings", async ({ page }) => {
  await page.route("**/api/quality", (route) => route.fulfill({ json: quality }));
  await openQuality(page);

  await expect(page.getByRole("heading", { name: "Match quality", level: 2 })).toBeVisible();
  await expect(page.getByTestId("ordering")).toHaveText("78% ± 6");
  const rows = page.getByRole("listitem");
  await expect(rows.nth(0)).toContainText("80–100%");
  await expect(rows.nth(0)).toContainText("80% liked (40/50)");
  await expect(rows.nth(1)).toContainText("60–79%");
  await expect(rows.nth(4)).toContainText("none rated");
  await expect(rows.nth(5)).toContainText("82% ± 9");
  await expect(rows.nth(6)).toContainText("too few to tell");
});

test("Match quality says so when there is nothing to measure", async ({ page }) => {
  await page.route("**/api/quality", (route) =>
    route.fulfill({ json: { total: 0, liked: 0, ordering: null, bands: [], periods: [] } }),
  );
  await openQuality(page);
  await expect(page.getByText("Nothing to measure yet.")).toBeVisible();
});

test("Match quality offers to sign in again when the session is gone", async ({ page }) => {
  await page.route("**/api/quality", (route) =>
    route.fulfill({ status: 401, json: { error: "Not signed in" } }),
  );
  await openQuality(page);
  await expect(page.getByRole("link", { name: "Sign in again" })).toBeVisible();
});
