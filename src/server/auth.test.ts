import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.ts";
import { type FetchFn, requireSession, type SignedInEnv } from "./auth.ts";
import type { AuthConfig } from "./env.ts";

const OWNER_ID = 583231;

const auth: AuthConfig = {
  githubClientId: "test-client-id",
  githubClientSecret: "test-client-secret",
  sessionSecret: "s".repeat(32),
  allowedGithubUserId: OWNER_ID,
  secureCookies: true,
};

/** Fakes GitHub's token and user endpoints; the user is `login` with numeric `id`. */
function fakeGithub(login: string, id = OWNER_ID) {
  const requests: { url: string; init: RequestInit }[] = [];
  const fetchFn: FetchFn = async (url, init) => {
    requests.push({ url, init });
    if (url === "https://github.com/login/oauth/access_token") {
      return Response.json({ access_token: "gho_test", token_type: "bearer", scope: "" });
    }
    if (url === "https://api.github.com/user") return Response.json({ login, id });
    return new Response("unexpected", { status: 500 });
  };
  return { fetchFn, requests };
}

function cookieHeader(res: Response) {
  return res.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
}

async function startLogin(app: ReturnType<typeof createApp>) {
  const res = await app.request("/api/auth/login");
  const location = new URL(res.headers.get("location") ?? "");
  return {
    res,
    location,
    state: location.searchParams.get("state") ?? "",
    cookie: cookieHeader(res),
  };
}

async function signIn(githubLogin: string, githubId = OWNER_ID) {
  const github = fakeGithub(githubLogin, githubId);
  const app = createApp({ auth, fetch: github.fetchFn });
  const login = await startLogin(app);
  const res = await app.request(`/api/auth/callback?code=test-code&state=${login.state}`, {
    headers: { cookie: login.cookie },
  });
  return { app, res, github };
}

describe("GitHub login", () => {
  it("redirects to GitHub with the client id and a state", async () => {
    const { res, location, state, cookie } = await startLogin(createApp({ auth }));
    expect(res.status).toBe(302);
    expect(location.origin + location.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(location.searchParams.get("client_id")).toBe("test-client-id");
    expect(state.length).toBeGreaterThanOrEqual(32);
    expect(cookie).toMatch(/^oauth_state=/);
  });

  it("gives the allowed account a session", async () => {
    const { app, res, github } = await signIn("octocat");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/");
    expect(res.headers.getSetCookie().some((c) => c.startsWith("session="))).toBe(true);

    const [token, user] = github.requests;
    expect(JSON.parse(String(token?.init.body))).toEqual({
      client_id: "test-client-id",
      client_secret: "test-client-secret",
      code: "test-code",
    });
    expect(new Headers(user?.init.headers).get("authorization")).toBe("Bearer gho_test");

    const me = await app.request("/api/auth/me", { headers: { cookie: cookieHeader(res) } });
    expect(me.status).toBe(200);
    expect(await me.json()).toEqual({ login: "octocat" });
  });

  it("refuses any other account and sets no session", async () => {
    const { res } = await signIn("mallory", 999);
    expect(res.status).toBe(403);
    expect(res.headers.getSetCookie().some((c) => c.startsWith("session="))).toBe(false);
  });

  it("refuses someone who registered the owner's old login after a rename", async () => {
    const { res } = await signIn("octocat", 999);
    expect(res.status).toBe(403);
    expect(res.headers.getSetCookie().some((c) => c.startsWith("session="))).toBe(false);
  });

  it("still lets the owner in after renaming their account", async () => {
    const { app, res } = await signIn("octocat-renamed");
    expect(res.status).toBe(302);
    const me = await app.request("/api/auth/me", { headers: { cookie: cookieHeader(res) } });
    expect(await me.json()).toEqual({ login: "octocat-renamed" });
  });

  it("refuses a callback whose state does not match", async () => {
    const github = fakeGithub("octocat");
    const app = createApp({ auth, fetch: github.fetchFn });
    const { cookie } = await startLogin(app);
    const res = await app.request("/api/auth/callback?code=test-code&state=forged", {
      headers: { cookie },
    });
    expect(res.status).toBe(400);
    expect(github.requests).toHaveLength(0);
    expect(res.headers.getSetCookie().some((c) => c.startsWith("session="))).toBe(false);
  });

  it("refuses a callback without the state cookie", async () => {
    const github = fakeGithub("octocat");
    const app = createApp({ auth, fetch: github.fetchFn });
    const { state } = await startLogin(app);
    const res = await app.request(`/api/auth/callback?code=test-code&state=${state}`);
    expect(res.status).toBe(400);
    expect(github.requests).toHaveLength(0);
  });

  it("fails cleanly when GitHub rejects the code", async () => {
    const fetchFn: FetchFn = async () => Response.json({ error: "bad_verification_code" });
    const app = createApp({ auth, fetch: fetchFn });
    const { state, cookie } = await startLogin(app);
    const res = await app.request(`/api/auth/callback?code=used&state=${state}`, {
      headers: { cookie },
    });
    expect(res.status).toBe(502);
  });

  it("reports 401 from /me when signed out", async () => {
    const res = await createApp({ auth }).request("/api/auth/me");
    expect(res.status).toBe(401);
  });

  it("refuses a session once the allowed account changes", async () => {
    const { res } = await signIn("octocat");
    const app = createApp({ auth: { ...auth, allowedGithubUserId: OWNER_ID + 1 } });
    const me = await app.request("/api/auth/me", { headers: { cookie: cookieHeader(res) } });
    expect(me.status).toBe(401);
  });

  it("clears the session on logout", async () => {
    const res = await createApp({ auth }).request("/api/auth/logout", {
      method: "POST",
      headers: { "sec-fetch-site": "same-origin" },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get("set-cookie")).toMatch(/^session=;.*Max-Age=0/);
  });

  it("refuses a logout posted by another site", async () => {
    const res = await createApp({ auth }).request("/api/auth/logout", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "sec-fetch-site": "cross-site",
        origin: "https://evil.example",
      },
    });
    expect(res.status).toBe(403);
    expect(res.headers.get("set-cookie")).toBeNull();
  });
});

describe("requireSession", () => {
  function privateApp() {
    const app = new Hono<SignedInEnv>();
    app.get("/private", requireSession(auth), (c) => c.json({ login: c.var.login }));
    return app;
  }

  it("refuses a request without a session", async () => {
    const res = await privateApp().request("/private");
    expect(res.status).toBe(401);
  });

  it("lets the signed-in account through", async () => {
    const { res: signedIn } = await signIn("octocat");
    const res = await privateApp().request("/private", {
      headers: { cookie: cookieHeader(signedIn) },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ login: "octocat" });
  });

  it("refuses a tampered session", async () => {
    const { res: signedIn } = await signIn("octocat");
    // Keep the signature, change the signed value.
    const tampered = cookieHeader(signedIn).replace("octocat", "mallory");
    expect(tampered).toContain("mallory");
    const res = await privateApp().request("/private", { headers: { cookie: tampered } });
    expect(res.status).toBe(401);
  });
});

describe("API routes", () => {
  it("are private unless public", async () => {
    const { app, res: signedIn } = await signIn("octocat");
    const cookie = cookieHeader(signedIn);
    expect((await app.request("/api/anything")).status).toBe(401);
    expect((await app.request("/api/anything", { headers: { cookie } })).status).toBe(404);
  });

  it("keep health public", async () => {
    const res = await createApp({ auth }).request("/api/health");
    expect(res.status).toBe(200);
  });
});
