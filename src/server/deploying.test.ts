import { describe, expect, it } from "vitest";
import {
  createDeployingApp,
  DEPLOYING_HEADER,
  deployingFromEnv,
  deployingPage,
} from "./deploying.ts";

const deploying = {
  pr: 38,
  title: "Add <Lemmy> & more",
  runUrl: "https://github.com/Kleist/Reader/actions/runs/1",
};

describe("deployingFromEnv", () => {
  it("is off without PREVIEW_DEPLOYING", () => {
    expect(deployingFromEnv({})).toBeUndefined();
    expect(deployingFromEnv({ PREVIEW_DEPLOYING: "" })).toBeUndefined();
  });

  it("reads the PR being deployed", () => {
    expect(
      deployingFromEnv({
        PREVIEW_DEPLOYING: "38",
        PREVIEW_DEPLOYING_TITLE: " Add <Lemmy> & more ",
        PREVIEW_DEPLOY_RUN_URL: deploying.runUrl,
      }),
    ).toEqual(deploying);
  });

  it("drops a run link that is not on github.com", () => {
    expect(
      deployingFromEnv({
        PREVIEW_DEPLOYING: "38",
        PREVIEW_DEPLOY_RUN_URL: "https://evil.example/x",
      }),
    ).toEqual({ pr: 38, title: "", runUrl: undefined });
  });

  it("still shows the page when the PR number is malformed, without it", () => {
    expect(deployingFromEnv({ PREVIEW_DEPLOYING: "yes" })).toEqual({
      pr: undefined,
      title: "",
      runUrl: undefined,
    });
    const html = deployingPage({ pr: undefined, title: "", runUrl: undefined });
    expect(html).toContain("Deploying new preview");
    expect(html).not.toContain("PR #");
  });
});

describe("createDeployingApp", () => {
  const app = createDeployingApp(deploying);

  it("passes the health check, marked as deploying", async () => {
    const res = await app.request("/api/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, deploying: true });
  });

  it("refuses every other API call, so nothing reads the database being reset", async () => {
    for (const [method, path] of [
      ["GET", "/api/queue"],
      ["GET", "/api/me"],
      ["POST", "/api/feedback"],
    ] as const) {
      const res = await app.request(path, { method });
      expect(res.status).toBe(503);
      expect(res.headers.get(DEPLOYING_HEADER)).toBe("1");
    }
  });

  it("shows the deploying page, with the title escaped, on any other path", async () => {
    const res = await app.request("/reading-list");
    expect(res.status).toBe(503);
    const html = await res.text();
    expect(html).toContain("Deploying new preview");
    expect(html).toContain("PR #38: Add &lt;Lemmy&gt; &amp; more");
    expect(html).toContain(`href="${deploying.runUrl}"`);
    expect(html).toContain('http-equiv="refresh"');
  });
});
