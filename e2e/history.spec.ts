import { syntheticArticles } from "../src/web/syntheticArticles.ts";
import { expect, openFirstArticle, test } from "./support/signedIn.ts";

const [first, second, third] = syntheticArticles;
if (!first || !second || !third) throw new Error("Need three synthetic articles");

test("History lists every rating and Loved only the loved articles", async ({ page }) => {
  await openFirstArticle(page);
  await page.getByRole("button", { name: "Love it" }).click();
  await expect(page.getByRole("heading", { name: second.title, level: 2 })).toBeVisible();
  await page.getByRole("button", { name: "Don't like" }).click();
  await expect(page.getByRole("heading", { name: third.title, level: 2 })).toBeVisible();

  const menu = page.getByRole("dialog", { name: "Navigation" });
  await page.getByRole("button", { name: "Menu" }).click();
  await menu.getByRole("button", { name: "History" }).click();
  await expect(page.getByRole("heading", { name: "History", level: 2 })).toBeVisible();
  const rows = page.getByRole("listitem");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText(second.title);
  await expect(rows.nth(0).getByTestId("rating")).toHaveText("Disliked");
  await expect(rows.nth(1)).toContainText(first.title);
  await expect(rows.nth(1).getByTestId("rating")).toHaveText("♥ Loved");

  // An opened article shows its rating; Back returns to the list.
  await rows.nth(1).getByRole("button").click();
  await expect(page.getByRole("heading", { name: first.title, level: 2 })).toBeVisible();
  await expect(page.getByRole("article").getByTestId("rating")).toHaveText("♥ Loved");
  await page.goBack();
  await expect(page.getByRole("heading", { name: "History", level: 2 })).toBeVisible();

  await page.getByRole("button", { name: "Menu" }).click();
  await menu.getByRole("button", { name: "Loved" }).click();
  await expect(page.getByRole("heading", { name: "Loved", level: 2 })).toBeVisible();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(first.title);
  await expect(rows.first().getByTestId("rating")).toHaveText("♥ Loved");

  // Back goes through the menu views in the order they were opened.
  await page.goBack();
  await expect(page.getByRole("heading", { name: "History", level: 2 })).toBeVisible();
});
