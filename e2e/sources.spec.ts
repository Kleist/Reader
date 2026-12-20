import type { Page } from "@playwright/test";
import {
  createSourceRequestSchema,
  type Source,
  updateSourceRequestSchema,
} from "../src/shared/sources.ts";
import { syntheticArticles } from "../src/web/syntheticArticles.ts";
import { expect, test } from "./support/signedIn.ts";

function initialSources(): Source[] {
  return [
    {
      id: 1,
      kind: "feed",
      title: "Alpha Blog",
      url: "https://alpha.example.org/feed.xml",
      enabled: true,
      lastFetchedAt: null,
    },
    {
      id: 2,
      kind: "feed",
      title: "Gamma Feed",
      url: "https://gamma.example.org/atom.xml",
      enabled: true,
      lastFetchedAt: null,
    },
    {
      id: 3,
      kind: "feed",
      title: "Paused Feed",
      url: "https://paused.example.org/rss.xml",
      enabled: false,
      lastFetchedAt: null,
    },
  ];
}

async function mockSourcesApi(page: Page, seed: Source[]) {
  let nextId = Math.max(0, ...seed.map((s) => s.id)) + 1;
  const rows = [...seed];

  await page.route("**/api/sources", async (route) => {
    const method = route.request().method();
    if (method === "GET") {
      await route.fulfill({ json: { sources: rows } });
      return;
    }
    if (method === "POST") {
      const body = createSourceRequestSchema.parse(route.request().postDataJSON());
      if (body.kind === "feed" && rows.some((s) => s.url === body.url)) {
        await route.fulfill({
          status: 409,
          json: { error: "A source with that URL already exists" },
        });
        return;
      }
      const created: Source = {
        id: nextId++,
        kind: body.kind,
        title: body.title,
        url: body.kind === "feed" ? body.url : null,
        enabled: true,
        lastFetchedAt: null,
      };
      rows.push(created);
      await route.fulfill({ status: 201, json: { source: created } });
      return;
    }
    await route.abort();
  });

  await page.route("**/api/sources/*", async (route) => {
    if (route.request().method() !== "PATCH") {
      await route.abort();
      return;
    }
    const id = Number(route.request().url().split("/").pop());
    const idx = rows.findIndex((s) => s.id === id);
    if (idx === -1) {
      await route.fulfill({ status: 404, json: { error: "Unknown source" } });
      return;
    }
    const existing = rows[idx];
    if (!existing) {
      await route.fulfill({ status: 404, json: { error: "Unknown source" } });
      return;
    }
    const body = updateSourceRequestSchema.parse(route.request().postDataJSON());
    if (body.url !== undefined && rows.some((s) => s.id !== id && s.url === body.url)) {
      await route.fulfill({
        status: 409,
        json: { error: "A source with that URL already exists" },
      });
      return;
    }
    const updated: Source = {
      ...existing,
      ...(body.title !== undefined && { title: body.title }),
      ...(body.url !== undefined && { url: body.url }),
      ...(body.enabled !== undefined && { enabled: body.enabled }),
    };
    rows[idx] = updated;
    await route.fulfill({ json: { source: updated } });
  });
}

async function openSourcesDialog(page: Page) {
  await page.getByRole("button", { name: "Menu" }).click();
  await page
    .getByRole("dialog", { name: "Navigation" })
    .getByRole("button", { name: "Sources" })
    .click();
  const dialog = page.getByRole("dialog", { name: "Sources" });
  await expect(dialog).toBeVisible();
  return dialog;
}

test("opens Sources dialog from burger menu, adds sorted feed without triggering shortcuts, and adds Hacker News", async ({
  page,
}) => {
  await mockSourcesApi(page, initialSources());
  await page.goto("/");
  await expect(page.getByText(`${syntheticArticles.length} left`)).toBeVisible();

  const dialog = await openSourcesDialog(page);
  const items = dialog.getByRole("listitem");
  await expect(items).toHaveCount(3);
  await expect(items.nth(0)).toContainText("Alpha Blog");
  await expect(items.nth(1)).toContainText("Gamma Feed");
  await expect(items.nth(2)).toContainText("Paused Feed");

  // Real keystrokes containing "?" and queue shortcuts must not fire shortcuts behind the dialog.
  await dialog.getByLabel("New source title").pressSequentially("Beta Lore");
  await dialog
    .getByLabel("New source URL")
    .pressSequentially("https://lore.example.org/linux-media/?q=s:foo&x=A");
  await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeHidden();
  await expect(page.getByText(`${syntheticArticles.length} left`)).toBeVisible();
  await dialog.getByRole("button", { name: "Add", exact: true }).click();

  await expect(items).toHaveCount(4);
  await expect(items.nth(0)).toContainText("Alpha Blog");
  await expect(items.nth(1)).toContainText("Beta Lore");
  await expect(items.nth(2)).toContainText("Gamma Feed");
  await expect(items.nth(3)).toContainText("Paused Feed");

  // Switching kind to hackernews hides the URL input.
  await dialog.getByLabel("Source kind").selectOption("hackernews");
  await expect(dialog.getByLabel("New source URL")).toBeHidden();
  await dialog.getByLabel("New source title").fill("HN Top");
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await expect(items).toHaveCount(5);
  await expect(dialog).toContainText("HN Top");

  // Escape closes the dialog.
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("opens Sources dialog from the reading list view", async ({ page }) => {
  await mockSourcesApi(page, initialSources());
  await page.goto("/");
  await page.getByRole("button", { name: "Menu" }).click();
  await page
    .getByRole("dialog", { name: "Navigation" })
    .getByRole("button", { name: "Reading list" })
    .click();
  await expect(page.getByRole("heading", { name: "Reading list", level: 2 })).toBeVisible();

  const dialog = await openSourcesDialog(page);
  await expect(dialog.getByRole("listitem")).toHaveCount(3);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("heading", { name: "Reading list", level: 2 })).toBeVisible();
});

test("edits a source inline, supports Cancel, and toggles enabled state", async ({ page }) => {
  await mockSourcesApi(page, initialSources());
  await page.goto("/");
  const dialog = await openSourcesDialog(page);

  const firstRow = dialog.getByRole("listitem").filter({ hasText: "Alpha Blog" });
  await firstRow.getByRole("button", { name: "Edit Alpha Blog" }).click();
  await dialog.getByLabel("Title", { exact: true }).fill("Alpha Discarded");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(firstRow).toContainText("Alpha Blog");
  await expect(dialog).not.toContainText("Alpha Discarded");

  await firstRow.getByRole("button", { name: "Edit Alpha Blog" }).click();
  await dialog.getByLabel("Title", { exact: true }).fill("Alpha Renamed");
  await dialog.getByLabel("Feed URL", { exact: true }).fill("https://alpha.example.org/new.xml");
  await dialog.getByRole("button", { name: "Save" }).click();

  const renamedRow = dialog.getByRole("listitem").filter({ hasText: "Alpha Renamed" });
  await expect(renamedRow).toContainText("https://alpha.example.org/new.xml");
  await renamedRow.getByRole("button", { name: "Disable Alpha Renamed" }).click();
  await expect(renamedRow.getByRole("button", { name: "Enable Alpha Renamed" })).toBeVisible();
  await renamedRow.getByRole("button", { name: "Enable Alpha Renamed" }).click();
  await expect(renamedRow.getByRole("button", { name: "Disable Alpha Renamed" })).toBeVisible();
});

test("surfaces duplicate URL errors, signed-out state, and clears Sign in again on later errors", async ({
  page,
}) => {
  await mockSourcesApi(page, initialSources());
  let postCount = 0;
  await page.route("**/api/sources", async (route) => {
    if (route.request().method() !== "POST") {
      await route.fallback();
      return;
    }
    postCount += 1;
    if (postCount === 1) {
      await route.fulfill({ status: 401, json: { error: "Not signed in" } });
      return;
    }
    await route.fallback();
  });

  await page.goto("/");
  const dialog = await openSourcesDialog(page);

  await dialog.getByLabel("New source title").fill("Duplicate Alpha");
  await dialog.getByLabel("New source URL").fill("https://alpha.example.org/feed.xml");
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("You have been signed out.");
  await expect(dialog.getByRole("link", { name: "Sign in again" })).toHaveAttribute(
    "href",
    "/api/auth/login",
  );

  // A subsequent non-401 error must clear the stale "Sign in again" link.
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("A source with that URL already exists");
  await expect(dialog.getByRole("link", { name: "Sign in again" })).toBeHidden();

  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();

  await page.route("**/api/sources", (route) =>
    route.fulfill({ status: 401, json: { error: "Not signed in" } }),
  );
  await openSourcesDialog(page);
  await expect(dialog.getByRole("alert")).toContainText("You have been signed out.");
  await expect(dialog.getByRole("link", { name: "Sign in again" })).toHaveAttribute(
    "href",
    "/api/auth/login",
  );
  await expect(dialog.getByRole("button", { name: "Add", exact: true })).toBeDisabled();
});
