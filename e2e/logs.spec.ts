import { expect, test } from "./support/signedIn.ts";

test("the Logs view shows the server's recent lines, newest first", async ({ page }) => {
  await page.route("**/api/logs", (route) =>
    route.fulfill({
      json: {
        entries: [
          {
            id: 2,
            at: "2026-12-21T07:00:02Z",
            level: "info",
            message: "rank: 3 likes and 1 dislikes with embeddings; need 5 of each",
          },
          { id: 1, at: "2026-12-21T07:00:01Z", level: "error", message: "fetch: source 4 failed" },
        ],
      },
    }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Menu" }).click();
  await page
    .getByRole("dialog", { name: "Navigation" })
    .getByRole("button", { name: "Logs" })
    .click();

  await expect(page.getByRole("heading", { name: "Logs", level: 2 })).toBeVisible();
  const lines = page.getByRole("listitem");
  await expect(lines).toHaveCount(2);
  await expect(lines.nth(0)).toContainText("need 5 of each");
  await expect(lines.nth(1)).toContainText("fetch: source 4 failed");
});

test("the Logs view offers to sign in again when the session is gone", async ({ page }) => {
  await page.route("**/api/logs", (route) =>
    route.fulfill({ status: 401, json: { error: "Not signed in" } }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Menu" }).click();
  await page
    .getByRole("dialog", { name: "Navigation" })
    .getByRole("button", { name: "Logs" })
    .click();
  await expect(page.getByRole("alert")).toContainText("You have been signed out.");
  await expect(page.getByRole("link", { name: "Sign in again" })).toBeVisible();
});

test("Refresh keeps the lines on screen until the new ones arrive", async ({ page }) => {
  let calls = 0;
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/logs", async (route) => {
    calls++;
    if (calls > 1) await held;
    const entries = [
      { id: calls, at: "2026-12-21T07:00:00Z", level: "info", message: `run ${calls}` },
    ];
    await route.fulfill({ json: { entries } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Menu" }).click();
  await page
    .getByRole("dialog", { name: "Navigation" })
    .getByRole("button", { name: "Logs" })
    .click();
  await expect(page.getByRole("listitem")).toContainText("run 1");

  await page.getByRole("button", { name: "Refresh" }).click();
  await expect(page.getByRole("button", { name: "Refresh" })).toBeDisabled();
  await expect(page.getByRole("listitem")).toContainText("run 1");
  release();
  await expect(page.getByRole("listitem")).toContainText("run 2");
});
