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
  },
});
