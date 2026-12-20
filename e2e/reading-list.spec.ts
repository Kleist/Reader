import { syntheticArticles } from "../src/web/syntheticArticles.ts";
import { expect, test } from "./support/signedIn.ts";

const [first, second] = syntheticArticles;
if (!first || !second) throw new Error("Need two synthetic articles");

test("burger menu navigates between Queue and Reading list", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: first.title, level: 2 })).toBeVisible();

  // Open menu and confirm shortcuts don't fire behind it.
  await page.getByRole("button", { name: "Menu" }).click();
  const menu = page.getByRole("dialog", { name: "Navigation" });
  await expect(menu).toBeVisible();
  await page.keyboard.press("l");
  await page.keyboard.press("?");
  await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeHidden();
  await expect(page.getByText(`${syntheticArticles.length} left`)).toBeVisible();

  // Close with Escape.
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();

  // Save the first article for later.
  await page.getByRole("button", { name: "Like", exact: true }).click();
  await expect(page.getByRole("heading", { name: second.title, level: 2 })).toBeVisible();

  // Open menu and switch to Reading list.
  await page.getByRole("button", { name: "Menu" }).click();
  await menu.getByRole("button", { name: "Reading list" }).click();
  await expect(menu).toBeHidden();
  await expect(page.getByRole("heading", { name: "Reading list", level: 2 })).toBeVisible();
  await expect(page.getByText("1 saved")).toBeVisible();
  const item = page.getByRole("listitem");
  await expect(item).toHaveCount(1);
  await expect(item).toContainText(first.title);
  await expect(item).toContainText(first.sourceTitle);

  // Queue shortcuts stay paused while viewing the reading list.
  await page.keyboard.press("l");

  // Switch back to Queue; state and Undo are preserved.
  await page.getByRole("button", { name: "Menu" }).click();
  await menu.getByRole("button", { name: "Queue" }).click();
  await expect(page.getByRole("heading", { name: second.title, level: 2 })).toBeVisible();
  await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();
});

test("shows an empty state when no articles are saved for later", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Menu" }).click();
  await page
    .getByRole("dialog", { name: "Navigation" })
    .getByRole("button", { name: "Reading list" })
    .click();
  await expect(page.getByText("Nothing saved yet")).toBeVisible();
  await expect(page.getByText("0 saved")).toBeVisible();
});

test("shows reading list headlines in the order returned by the API", async ({ page }) => {
  const ordered = [second, first].map(({ contentHtml: _, ...headline }) => headline);
  await page.route("**/api/reading-list", (route) =>
    route.fulfill({ json: { articles: ordered } }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Menu" }).click();
  await page
    .getByRole("dialog", { name: "Navigation" })
    .getByRole("button", { name: "Reading list" })
    .click();

  await expect(page.getByText("2 saved")).toBeVisible();
  const items = page.getByRole("listitem");
  await expect(items.nth(0)).toContainText(second.title);
  await expect(items.nth(1)).toContainText(first.title);
});

test("offers to sign in again when the reading list session is gone", async ({ page }) => {
  await page.route("**/api/reading-list", (route) =>
    route.fulfill({ status: 401, json: { error: "Not signed in" } }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Menu" }).click();
  await page
    .getByRole("dialog", { name: "Navigation" })
    .getByRole("button", { name: "Reading list" })
    .click();
  await expect(page.getByRole("alert")).toContainText("You have been signed out.");
  await expect(page.getByRole("link", { name: "Sign in again" })).toHaveAttribute(
    "href",
    "/api/auth/login",
  );
});
