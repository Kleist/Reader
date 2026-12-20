import { describe, expect, it } from "vitest";
import { loadAuthConfig } from "./env.ts";

const validEnv = {
  GITHUB_CLIENT_ID: "test-client-id",
  GITHUB_CLIENT_SECRET: "test-client-secret",
  SESSION_SECRET: "x".repeat(32),
  ALLOWED_GITHUB_LOGIN: "octocat",
};

describe("loadAuthConfig", () => {
  it("reads the auth settings", () => {
    expect(loadAuthConfig(validEnv)).toEqual({
      githubClientId: "test-client-id",
      githubClientSecret: "test-client-secret",
      sessionSecret: "x".repeat(32),
      allowedGithubLogin: "octocat",
      secureCookies: false,
    });
  });

  it("uses Secure cookies in production", () => {
    expect(loadAuthConfig({ ...validEnv, NODE_ENV: "production" }).secureCookies).toBe(true);
  });

  it("names every missing variable", () => {
    expect(() => loadAuthConfig({})).toThrow(
      /GITHUB_CLIENT_ID.*GITHUB_CLIENT_SECRET.*SESSION_SECRET.*ALLOWED_GITHUB_LOGIN/,
    );
  });

  it("refuses a short session secret", () => {
    expect(() => loadAuthConfig({ ...validEnv, SESSION_SECRET: "short" })).toThrow(/at least 32/);
  });
});
