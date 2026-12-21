import type { Locator, Page } from "@playwright/test";
import { syntheticArticles } from "../src/web/syntheticArticles.ts";
import { dragCard } from "./support/drag.ts";
import { expect, test } from "./support/signedIn.ts";

const [first, second, third] = syntheticArticles;
if (!first || !second || !third) throw new Error("Need three synthetic articles");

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
  await expect(item.getByTestId("rating")).toHaveText("Liked");
  await expect(item.getByTestId("score")).toHaveText("92% match");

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

async function dragRow(page: Page, hasTouch: boolean, row: Locator, dx: number, steps = 12) {
  const box = await row.boundingBox();
  if (!box) throw new Error("Row is not visible");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const at = (i: number) => ({ x: x + (dx * i) / steps, y });

  if (hasTouch) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at(0)] });
    for (let i = 1; i <= steps; i++) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [at(i)] });
      await page.waitForTimeout(16);
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await cdp.detach();
  } else {
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let i = 1; i <= steps; i++) {
      await page.mouse.move(at(i).x, at(i).y);
      await page.waitForTimeout(16);
    }
    await page.mouse.up();
  }
}

test("swiping right marks a saved article as read and left as not interesting", async ({
  page,
  hasTouch,
}) => {
  const sent: unknown[] = [];
  page.on("request", (req) => {
    if (req.url().endsWith("/api/feedback") && req.method() === "POST") {
      sent.push(req.postDataJSON());
    }
  });

  await page.goto("/");
  await page.getByRole("button", { name: "Like", exact: true }).click();
  await expect(page.getByRole("heading", { name: second.title, level: 2 })).toBeVisible();
  await page.getByRole("button", { name: "Like", exact: true }).click();
  await expect(page.getByRole("heading", { name: third.title, level: 2 })).toBeVisible();

  await page.getByRole("button", { name: "Menu" }).click();
  await page
    .getByRole("dialog", { name: "Navigation" })
    .getByRole("button", { name: "Reading list" })
    .click();
  await expect(page.getByText("2 saved")).toBeVisible();

  await dragRow(page, hasTouch, page.getByRole("listitem").filter({ hasText: first.title }), 180);
  await expect(page.getByRole("status")).toHaveText(`Marked as read: ${first.title}`);
  await expect(page.getByText("1 saved")).toBeVisible();

  await dragRow(page, hasTouch, page.getByRole("listitem").filter({ hasText: second.title }), -180);
  await expect(page.getByRole("status")).toHaveText(`Marked as not interesting: ${second.title}`);
  await expect(page.getByText("0 saved")).toBeVisible();
  await expect(page.getByText("Nothing saved yet")).toBeVisible();

  expect(sent.slice(-2)).toEqual([
    { articleId: first.id, gesture: "scrolledToEnd" },
    { articleId: second.id, gesture: "swipeLeft" },
  ]);

  // Navigating away and back confirms both stay removed.
  await page.getByRole("button", { name: "Menu" }).click();
  await page
    .getByRole("dialog", { name: "Navigation" })
    .getByRole("button", { name: "Queue" })
    .click();
  await page.getByRole("button", { name: "Menu" }).click();
  await page
    .getByRole("dialog", { name: "Navigation" })
    .getByRole("button", { name: "Reading list" })
    .click();
  await expect(page.getByText("Nothing saved yet")).toBeVisible();
});

test("restores a swiped reading list article when saving feedback fails", async ({
  page,
  hasTouch,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Like", exact: true }).click();
  await expect(page.getByRole("heading", { name: second.title, level: 2 })).toBeVisible();

  await page.getByRole("button", { name: "Menu" }).click();
  await page
    .getByRole("dialog", { name: "Navigation" })
    .getByRole("button", { name: "Reading list" })
    .click();
  await expect(page.getByText("1 saved")).toBeVisible();

  await page.route("**/api/feedback", (route) => route.fulfill({ status: 500 }));
  await dragRow(page, hasTouch, page.getByRole("listitem").filter({ hasText: first.title }), 180);

  await expect(page.getByRole("alert")).toContainText("Could not update that article.");
  await expect(page.getByText("1 saved")).toBeVisible();
  await expect(page.getByRole("listitem")).toContainText(first.title);
});

async function saveAndOpenReadingList(page: Page, count: number) {
  await page.goto("/");
  for (let i = 0; i < count; i++) {
    const next = syntheticArticles[i + 1];
    await page.getByRole("button", { name: "Like", exact: true }).click();
    if (next) {
      await expect(page.getByRole("heading", { name: next.title, level: 2 })).toBeVisible();
    }
  }
  await page.getByRole("button", { name: "Menu" }).click();
  await page
    .getByRole("dialog", { name: "Navigation" })
    .getByRole("button", { name: "Reading list" })
    .click();
  await expect(page.getByText(`${count} saved`)).toBeVisible();
}

test("clicking a reading list article opens its card and supports back, Escape, and menu navigation", async ({
  page,
}) => {
  await saveAndOpenReadingList(page, 2);

  await page.getByRole("button", { name: new RegExp(first.title) }).click();
  await expect(page.getByRole("heading", { name: first.title, level: 2 })).toBeVisible();
  const content = page.getByRole("article").getByTestId("article-content");
  await expect(content).toBeVisible();

  const link = page.getByRole("link", { name: first.title });
  await expect(link).toHaveAttribute("target", "_blank");
  if (first.url) {
    await expect(link).toHaveAttribute("href", first.url);
  }

  // Opening the menu and pressing Escape closes only the menu, not the card.
  await page.getByRole("button", { name: "Menu" }).click();
  const menu = page.getByRole("dialog", { name: "Navigation" });
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(page.getByRole("heading", { name: first.title, level: 2 })).toBeVisible();

  // Selecting Reading list in the menu returns to the list.
  await page.getByRole("button", { name: "Menu" }).click();
  await menu.getByRole("button", { name: "Reading list" }).click();
  await expect(page.getByRole("heading", { name: "Reading list", level: 2 })).toBeVisible();

  // Opening again and pressing Escape returns to the list and restores focus.
  const firstRowButton = page.getByRole("button", { name: new RegExp(first.title) });
  await firstRowButton.click();
  await expect(page.getByRole("heading", { name: first.title, level: 2 })).toBeVisible();
  const backButton = page.getByRole("button", { name: "Reading list" });
  await expect(backButton).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("heading", { name: "Reading list", level: 2 })).toBeVisible();
  await expect(firstRowButton).toBeFocused();

  // Back button returns to the list as well.
  await firstRowButton.click();
  await expect(page.getByRole("heading", { name: first.title, level: 2 })).toBeVisible();
  await backButton.click();
  await expect(page.getByRole("heading", { name: "Reading list", level: 2 })).toBeVisible();
  await expect(firstRowButton).toBeFocused();
});

test("the browser's Back returns from an article to the list, then to the previous view", async ({
  page,
}) => {
  await saveAndOpenReadingList(page, 2);
  await page.getByRole("button", { name: new RegExp(first.title) }).click();
  await expect(page.getByRole("heading", { name: first.title, level: 2 })).toBeVisible();

  await page.goBack();
  await expect(page.getByRole("heading", { name: "Reading list", level: 2 })).toBeVisible();
  await expect(page.getByText("2 saved")).toBeVisible();

  // Rating an opened article moves to the next one in place: Back still returns to the list.
  await page.getByRole("button", { name: new RegExp(first.title) }).click();
  await page.getByRole("button", { name: "Mark as read" }).click();
  await expect(page.getByRole("heading", { name: second.title, level: 2 })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Reading list", level: 2 })).toBeVisible();
  await expect(page.getByText("1 saved")).toBeVisible();

  // Rating the last article returns to the list without leaving an extra entry behind.
  await page.getByRole("button", { name: new RegExp(second.title) }).click();
  await page.getByRole("button", { name: "Mark as read" }).click();
  await expect(page.getByText("Nothing saved yet")).toBeVisible();

  // Back again leaves the reading list for the view that was open before it.
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Reading list", level: 2 })).toBeHidden();
  await expect(page.getByRole("heading", { name: third.title, level: 2 })).toBeVisible();
});

test("swiping an opened reading list card advances to the next article and returns to list after the last", async ({
  page,
  hasTouch,
}) => {
  const sent: unknown[] = [];
  page.on("request", (req) => {
    if (req.url().endsWith("/api/feedback") && req.method() === "POST") {
      sent.push(req.postDataJSON());
    }
  });

  await saveAndOpenReadingList(page, 3);

  // Start in the middle so swiping the last item returns to the list with the first still saved.
  await page.getByRole("button", { name: new RegExp(second.title) }).click();
  await expect(page.getByRole("heading", { name: second.title, level: 2 })).toBeVisible();

  await dragCard(page, hasTouch, { dx: 180 });
  await expect(page.getByRole("status")).toHaveText(`Marked as read: ${second.title}`);
  await expect(page.getByText("2 saved")).toBeVisible();
  await expect(page.getByRole("heading", { name: third.title, level: 2 })).toBeVisible();

  await dragCard(page, hasTouch, { dx: -180 });
  await expect(page.getByRole("status")).toHaveText(`Marked as not interesting: ${third.title}`);
  await expect(page.getByText("1 saved")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Reading list", level: 2 })).toBeVisible();
  await expect(page.getByRole("listitem")).toContainText(first.title);

  // Opening and swiping the remaining article returns to the empty state.
  await page.getByRole("button", { name: new RegExp(first.title) }).click();
  await expect(page.getByRole("heading", { name: first.title, level: 2 })).toBeVisible();
  await dragCard(page, hasTouch, { dx: 180 });
  await expect(page.getByText("0 saved")).toBeVisible();
  await expect(page.getByText("Nothing saved yet")).toBeVisible();

  await expect
    .poll(() => sent.slice(-3))
    .toEqual([
      { articleId: second.id, gesture: "scrolledToEnd" },
      { articleId: third.id, gesture: "swipeLeft" },
      { articleId: first.id, gesture: "scrolledToEnd" },
    ]);
});

test("card footer buttons mark reading list articles and advance", async ({ page }) => {
  await saveAndOpenReadingList(page, 2);

  await page.getByRole("button", { name: new RegExp(first.title) }).click();
  await expect(page.getByRole("heading", { name: first.title, level: 2 })).toBeVisible();

  await page.getByRole("button", { name: "Mark as read" }).click();
  await expect(page.getByRole("status")).toHaveText(`Marked as read: ${first.title}`);
  await expect(page.getByRole("heading", { name: second.title, level: 2 })).toBeVisible();

  await page.getByRole("button", { name: "Not interesting" }).click();
  await expect(page.getByRole("status")).toHaveText(`Marked as not interesting: ${second.title}`);
  await expect(page.getByText("Nothing saved yet")).toBeVisible();
});

test("returns to the reading list with an alert when loading an article card fails", async ({
  page,
}) => {
  await saveAndOpenReadingList(page, 1);

  await page.route(`**/api/articles/${first.id}`, (route) => route.fulfill({ status: 500 }));
  await page.getByRole("button", { name: new RegExp(first.title) }).click();
  await expect(page.getByRole("alert")).toContainText("Could not load that article.");
  await expect(page.getByRole("heading", { name: "Reading list", level: 2 })).toBeVisible();

  await page.route(`**/api/articles/${first.id}`, (route) =>
    route.fulfill({ status: 401, json: { error: "Not signed in" } }),
  );
  await page.getByRole("button", { name: new RegExp(first.title) }).click();
  await expect(page.getByRole("alert")).toContainText("You have been signed out.");
  await expect(page.getByRole("link", { name: "Sign in again" })).toHaveAttribute(
    "href",
    "/api/auth/login",
  );
  await expect(page.getByRole("heading", { name: "Reading list", level: 2 })).toBeVisible();
});

test("restores the article to the reading list when feedback fails from an opened card", async ({
  page,
  hasTouch,
}) => {
  await saveAndOpenReadingList(page, 1);

  await page.getByRole("button", { name: new RegExp(first.title) }).click();
  await expect(page.getByRole("heading", { name: first.title, level: 2 })).toBeVisible();

  await page.route("**/api/feedback", (route) => route.fulfill({ status: 500 }));
  await dragCard(page, hasTouch, { dx: 180 });

  await expect(page.getByRole("alert")).toContainText("Could not update that article.");
  await expect(page.getByText("1 saved")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Reading list", level: 2 })).toBeVisible();
  await expect(page.getByRole("listitem")).toContainText(first.title);
});
