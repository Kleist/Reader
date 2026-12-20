import { expect, test } from "@playwright/test";

test("signed-out visitors are asked to sign in", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Reader" })).toBeVisible();
  const signIn = page.getByRole("link", { name: "Sign in with GitHub" });
  await expect(signIn).toBeVisible();
  await expect(signIn).toHaveAttribute("href", "/api/auth/login");
  await expect(page.getByText("Nothing to read yet.")).toHaveCount(0);
});

test("sign-in starts the GitHub OAuth flow", async ({ request }) => {
  const res = await request.get("/api/auth/login", { maxRedirects: 0 });
  expect(res.status()).toBe(302);
  expect(res.headers().location).toMatch(/^https:\/\/github\.com\/login\/oauth\/authorize\?/);
});
