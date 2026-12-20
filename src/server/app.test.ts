import { describe, expect, it } from "vitest";
import { createApp } from "./app.ts";
import type { AuthConfig } from "./env.ts";

const auth: AuthConfig = {
  githubClientId: "test-client-id",
  githubClientSecret: "test-client-secret",
  sessionSecret: "s".repeat(32),
  allowedGithubLogin: "octocat",
  secureCookies: true,
};

describe("app", () => {
  it("reports health", async () => {
    const res = await createApp({ auth }).request("/api/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("returns 404 JSON for unknown API routes", async () => {
    const res = await createApp({ auth }).request("/api/does-not-exist");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Not found" });
  });
});
