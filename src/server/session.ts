import type { Context } from "hono";
import { deleteCookie, getSignedCookie, setSignedCookie } from "hono/cookie";
import { z } from "zod";

export const SESSION_COOKIE = "session";
export const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

export type SessionOptions = { secret: string; secure: boolean };

// The cookie is the whole session: no sessions table. The HMAC signature stops
// forgery, and the expiry inside the signed value stops replay of an old cookie,
// whatever the browser does with Max-Age.
const sessionSchema = z.object({ login: z.string().min(1), exp: z.number().int() });

const nowSeconds = () => Math.floor(Date.now() / 1000);

export async function startSession(c: Context, login: string, options: SessionOptions) {
  const value = JSON.stringify({ login, exp: nowSeconds() + SESSION_MAX_AGE_SECONDS });
  await setSignedCookie(c, SESSION_COOKIE, value, options.secret, {
    httpOnly: true,
    secure: options.secure,
    sameSite: "Lax",
    path: "/",
    maxAge: SESSION_MAX_AGE_SECONDS,
  });
}

/** The signed-in GitHub login, or undefined for a missing, tampered or expired cookie. */
export async function readSession(c: Context, secret: string): Promise<string | undefined> {
  const raw = await getSignedCookie(c, secret, SESSION_COOKIE);
  if (!raw) return undefined;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return undefined;
  }
  const session = sessionSchema.safeParse(json);
  if (!session.success || session.data.exp <= nowSeconds()) return undefined;
  return session.data.login;
}

export function endSession(c: Context, options: SessionOptions) {
  deleteCookie(c, SESSION_COOKIE, { path: "/", secure: options.secure });
}
