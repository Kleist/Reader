import { describe, expect, it } from "vitest";
import { fetchIntervalMinutes, loadAuthConfig, voyageApiKey } from "./env.ts";

const validEnv = {
  GITHUB_CLIENT_ID: "test-client-id",
  GITHUB_CLIENT_SECRET: "test-client-secret",
  SESSION_SECRET: "x".repeat(32),
  ALLOWED_GITHUB_USER_ID: "583231",
};

describe("loadAuthConfig", () => {
  it("reads the auth settings", () => {
    expect(loadAuthConfig(validEnv)).toEqual({
      githubClientId: "test-client-id",
      githubClientSecret: "test-client-secret",
      sessionSecret: "x".repeat(32),
      allowedGithubUserId: 583231,
      secureCookies: false,
    });
  });

  it("uses Secure cookies in production", () => {
    expect(loadAuthConfig({ ...validEnv, NODE_ENV: "production" }).secureCookies).toBe(true);
  });

  it("names every missing variable", () => {
    expect(() => loadAuthConfig({})).toThrow(
      /GITHUB_CLIENT_ID.*GITHUB_CLIENT_SECRET.*SESSION_SECRET.*ALLOWED_GITHUB_USER_ID/,
    );
  });

  it("refuses a user id that is not a number", () => {
    expect(() => loadAuthConfig({ ...validEnv, ALLOWED_GITHUB_USER_ID: "octocat" })).toThrow(
      /numeric GitHub user id/,
    );
  });

  it("refuses a short session secret", () => {
    expect(() => loadAuthConfig({ ...validEnv, SESSION_SECRET: "short" })).toThrow(/at least 32/);
  });
});

describe("fetchIntervalMinutes", () => {
  it("defaults to 20 minutes", () => {
    expect(fetchIntervalMinutes({})).toBe(20);
  });

  it("reads FETCH_INTERVAL_MINUTES", () => {
    expect(fetchIntervalMinutes({ FETCH_INTERVAL_MINUTES: "5" })).toBe(5);
  });

  it.each(["", "0", "1.5", "soon", "1441"])("refuses %j", (value) => {
    expect(() => fetchIntervalMinutes({ FETCH_INTERVAL_MINUTES: value })).toThrow(
      /FETCH_INTERVAL_MINUTES/,
    );
  });
});

describe("voyageApiKey", () => {
  it("reads VOYAGE_API_KEY", () => {
    expect(voyageApiKey({ VOYAGE_API_KEY: " pa-key " })).toBe("pa-key");
  });

  it.each([{}, { VOYAGE_API_KEY: "" }, { VOYAGE_API_KEY: "  " }])("is unset for %j", (env) => {
    expect(voyageApiKey(env)).toBeUndefined();
  });
});
