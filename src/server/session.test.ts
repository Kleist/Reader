import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  endSession,
  readSession,
  SESSION_MAX_AGE_SECONDS,
  type SessionOptions,
  startSession,
} from "./session.ts";

const options: SessionOptions = { secret: "s".repeat(32), secure: true };

function testApp() {
  const app = new Hono();
  app.post("/start", async (c) => {
    await startSession(c, { id: 583231, login: "octocat" }, options);
    return c.body(null, 204);
  });
  app.post("/end", (c) => {
    endSession(c, options);
    return c.body(null, 204);
  });
  app.get("/who", async (c) => c.json((await readSession(c, options.secret)) ?? null));
  return app;
}

async function sessionCookie(app: Hono) {
  const res = await app.request("/start", { method: "POST" });
  const setCookie = res.headers.get("set-cookie") ?? "";
  return { setCookie, cookie: setCookie.split(";")[0] ?? "" };
}

async function who(app: Hono, cookie: string) {
  const res = await app.request("/who", { headers: { cookie } });
  return ((await res.json()) as { login: string } | null)?.login ?? null;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("session cookie", () => {
  it("is HttpOnly, Secure, SameSite=Lax and expires", async () => {
    const { setCookie } = await sessionCookie(testApp());
    expect(setCookie).toMatch(/^session=/);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("Secure");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain(`Max-Age=${SESSION_MAX_AGE_SECONDS}`);
  });

  it("reads back the user id and login", async () => {
    const app = testApp();
    const { cookie } = await sessionCookie(app);
    const res = await app.request("/who", { headers: { cookie } });
    expect(await res.json()).toEqual({ id: 583231, login: "octocat" });
  });

  it("refuses a tampered cookie", async () => {
    const app = testApp();
    const { cookie } = await sessionCookie(app);
    const tampered = cookie.replace(
      encodeURIComponent('"octocat"'),
      encodeURIComponent('"mallory"'),
    );
    expect(tampered).not.toBe(cookie);
    expect(await who(app, tampered)).toBeNull();
  });

  it("refuses a cookie signed with another secret", async () => {
    const app = testApp();
    const { cookie } = await sessionCookie(app);
    expect(await readSessionWithSecret(cookie, "t".repeat(32))).toBeUndefined();
  });

  it("refuses an expired cookie", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const app = testApp();
    const { cookie } = await sessionCookie(app);
    vi.setSystemTime(Date.now() + SESSION_MAX_AGE_SECONDS * 1000 - 1000);
    expect(await who(app, cookie)).toBe("octocat");
    vi.setSystemTime(Date.now() + 2000);
    expect(await who(app, cookie)).toBeNull();
  });

  it("is cleared on end", async () => {
    const res = await testApp().request("/end", { method: "POST" });
    expect(res.headers.get("set-cookie")).toMatch(/^session=;.*Max-Age=0/);
  });
});

async function readSessionWithSecret(cookie: string, secret: string) {
  const app = new Hono();
  let login: string | undefined;
  app.get("/", async (c) => {
    login = (await readSession(c, secret))?.login;
    return c.body(null, 204);
  });
  await app.request("/", { headers: { cookie } });
  return login;
}
