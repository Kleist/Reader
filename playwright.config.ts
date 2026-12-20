import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "e2e",
  use: { baseURL: "http://localhost:3000" },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "android", use: { ...devices["Pixel 7"] } },
  ],
  webServer: {
    command: "pnpm build && NODE_ENV=production pnpm start",
    url: "http://localhost:3000/api/health",
    reuseExistingServer: !process.env.CI,
    // Synthetic values: the server needs them to start, and the tests never sign in.
    env: {
      GITHUB_CLIENT_ID: "e2e-client-id",
      GITHUB_CLIENT_SECRET: "e2e-client-secret",
      SESSION_SECRET: "e2e-session-secret-at-least-32-characters",
      ALLOWED_GITHUB_LOGIN: "e2e-user",
    },
  },
});
