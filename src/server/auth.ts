import { randomBytes } from "node:crypto";
import { Hono } from "hono";
import { deleteCookie, getSignedCookie, setSignedCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import type { AuthConfig } from "./env.ts";
import { endSession, readSession, type SessionUser, startSession } from "./session.ts";

/** The subset of fetch used to talk to GitHub; injectable so tests need no network. */
export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

const STATE_COOKIE = "oauth_state";
const STATE_MAX_AGE_SECONDS = 10 * 60;

const callbackQuerySchema = z.object({ code: z.string().min(1), state: z.string().min(1) });
const tokenResponseSchema = z.object({ access_token: z.string().min(1) });
const userResponseSchema = z.object({ id: z.number().int().positive(), login: z.string().min(1) });

/** Compares GitHub's numeric user id, which survives renames; logins can be re-registered. */
export function isAllowedUser(config: AuthConfig, user: SessionUser) {
  return user.id === config.allowedGithubUserId;
}

async function fetchGithubUser(config: AuthConfig, fetchFn: FetchFn, code: string) {
  try {
    const tokenRes = await fetchFn("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({
        client_id: config.githubClientId,
        client_secret: config.githubClientSecret,
        code,
      }),
    });
    // GitHub answers a bad or reused code with 200 and an error body, which fails this parse.
    const token = tokenResponseSchema.safeParse(await tokenRes.json());
    if (!tokenRes.ok || !token.success) return undefined;

    const userRes = await fetchFn("https://api.github.com/user", {
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token.data.access_token}`,
        "user-agent": "Reader",
      },
    });
    const user = userResponseSchema.safeParse(await userRes.json());
    if (!userRes.ok || !user.success) return undefined;
    return { id: user.data.id, login: user.data.login };
  } catch {
    return undefined;
  }
}

/** Context of a route behind requireSession: `c.var.login` is the signed-in GitHub login. */
export type SignedInEnv = { Variables: { login: string } };

/** Lets a request through only with a valid session of the allowed account; 401 otherwise. */
export function requireSession(config: AuthConfig) {
  return createMiddleware<SignedInEnv>(async (c, next) => {
    const user = await readSession(c, config.sessionSecret);
    if (user === undefined || !isAllowedUser(config, user)) {
      return c.json({ error: "Not signed in" }, 401);
    }
    c.set("login", user.login);
    await next();
  });
}

/**
 * GitHub OAuth web flow, mounted at /api/auth. The OAuth app's registered
 * callback URL decides where GitHub sends the browser back to, so no
 * redirect_uri is sent.
 */
export function authRoutes(config: AuthConfig, fetchFn: FetchFn) {
  const sessionOptions = { secret: config.sessionSecret, secure: config.secureCookies };
  const stateCookieOptions = { path: "/api/auth", secure: config.secureCookies };
  const app = new Hono();

  app.get("/login", async (c) => {
    // Ties the callback to a login this browser started, against login CSRF.
    const state = randomBytes(32).toString("base64url");
    await setSignedCookie(c, STATE_COOKIE, state, config.sessionSecret, {
      ...stateCookieOptions,
      httpOnly: true,
      sameSite: "Lax",
      maxAge: STATE_MAX_AGE_SECONDS,
    });
    const url = new URL("https://github.com/login/oauth/authorize");
    url.searchParams.set("client_id", config.githubClientId);
    url.searchParams.set("state", state);
    url.searchParams.set("allow_signup", "false");
    return c.redirect(url.toString());
  });

  app.get("/callback", async (c) => {
    const query = callbackQuerySchema.safeParse(c.req.query());
    const expectedState = await getSignedCookie(c, config.sessionSecret, STATE_COOKIE);
    deleteCookie(c, STATE_COOKIE, stateCookieOptions);
    if (!query.success || !expectedState || query.data.state !== expectedState) {
      return c.text("Sign-in failed: the request did not match. Try again.", 400);
    }

    const user = await fetchGithubUser(config, fetchFn, query.data.code);
    if (user === undefined) return c.text("Sign-in failed: GitHub did not confirm the user.", 502);
    if (!isAllowedUser(config, user)) return c.text("This GitHub account is not allowed.", 403);

    await startSession(c, user, sessionOptions);
    return c.redirect("/");
  });

  app.post("/logout", (c) => {
    endSession(c, sessionOptions);
    return c.body(null, 204);
  });

  app.get("/me", requireSession(config), (c) => c.json({ login: c.var.login }));

  return app;
}
