import type { Page } from "@playwright/test";
import { expect, test } from "./support/signedIn.ts";

const suggestions = [
  {
    id: 1,
    homeUrl: "https://stranger.example/",
    reason: "random",
    viaTitle: null,
    title: "A stranger's notebook",
    latest: [{ title: "On moss", url: "https://stranger.example/moss" }],
  },
  {
    id: 2,
    homeUrl: "https://friend.example/",
    reason: "liked",
    viaTitle: "Writing a parser",
    title: "Friend of the parser",
    latest: [{ title: "Lexers", url: null }],
  },
];

async function openExplore(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Menu" }).click();
  await page
    .getByRole("dialog", { name: "Navigation" })
    .getByRole("button", { name: "Explore" })
    .click();
}

test("Explore shows why each site is suggested, and follows or hides it", async ({ page }) => {
  const posted: string[] = [];
  await page.route("**/api/explore", (route) => route.fulfill({ json: { suggestions } }));
  await page.route("**/api/explore/*/*", async (route) => {
    posted.push(new URL(route.request().url()).pathname);
    await route.fulfill({ status: 204 });
  });
  await openExplore(page);

  const random = page.getByRole("region", { name: "Somewhere new" });
  const liked = page.getByRole("region", { name: "Linked from what you liked" });
  await expect(random.getByRole("link", { name: "On moss" })).toHaveAttribute(
    "href",
    "https://stranger.example/moss",
  );
  await expect(liked).toContainText("Via “Writing a parser”");

  await random.getByRole("button", { name: "Follow A stranger's notebook" }).click();
  await expect(random).toContainText("Following.");
  await expect(page.getByRole("status")).toHaveText("Following A stranger's notebook.");
  await expect(random.getByRole("listitem").first()).toBeFocused();
  await liked.getByRole("button", { name: "Not interested in Friend of the parser" }).click();
  await expect(liked).toBeHidden();
  await expect(page.getByRole("heading", { name: "Explore" })).toBeFocused();
  await expect(random).toBeVisible();
  expect(posted).toEqual(["/api/explore/1/follow", "/api/explore/2/dismiss"]);
});

test("Explore keeps a suggestion that could not be followed", async ({ page }) => {
  await page.route("**/api/explore", (route) => route.fulfill({ json: { suggestions } }));
  await page.route("**/api/explore/*/*", (route) => route.fulfill({ status: 500, json: {} }));
  await openExplore(page);
  const follow = page.getByRole("button", { name: "Follow A stranger's notebook" });
  await follow.click();
  await expect(page.getByRole("alert")).toContainText("Could not follow A stranger's notebook.");
  await expect(follow).toBeEnabled();
});

test("Explore says so when there is nothing to suggest", async ({ page }) => {
  await page.route("**/api/explore", (route) => route.fulfill({ json: { suggestions: [] } }));
  await openExplore(page);
  await expect(page.getByText("Nothing to suggest right now.")).toBeVisible();
});

test("a followed site can be picked in the source filter right away", async ({ page }) => {
  let followed = false;
  await page.route("**/api/explore", (route) => route.fulfill({ json: { suggestions } }));
  await page.route("**/api/explore/*/follow", async (route) => {
    followed = true;
    await route.fulfill({ status: 204 });
  });
  const source = (id: number, title: string) => ({
    id,
    kind: "feed",
    title,
    url: `https://${id}.example/feed`,
    enabled: true,
    lastFetchedAt: null,
  });
  await page.route("**/api/sources", (route) =>
    route.fulfill({
      json: {
        sources: [source(1, "One"), source(2, "Two"), ...(followed ? [source(3, "Three")] : [])],
      },
    }),
  );
  await openExplore(page);
  await page.getByRole("button", { name: "Follow A stranger's notebook" }).click();
  await expect(page.getByText("Following. Its articles")).toBeVisible();
  await page.goBack();
  await expect(
    page.getByLabel("Filter by source").getByRole("option", { name: "Three" }),
  ).toBeAttached();
});
