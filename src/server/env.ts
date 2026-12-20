import { z } from "zod";

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable ${name}`);
  return value;
}

const authEnvSchema = z.object({
  GITHUB_CLIENT_ID: z.string().min(1),
  GITHUB_CLIENT_SECRET: z.string().min(1),
  // Signs the session cookie; anyone who knows it can sign in.
  SESSION_SECRET: z.string().min(32, "SESSION_SECRET must be at least 32 characters"),
  // GitHub's numeric user id, not the login: a login can be renamed and then re-registered
  // by someone else, the id never changes. Find yours with: gh api user --jq .id
  ALLOWED_GITHUB_USER_ID: z
    .string()
    .regex(/^[1-9]\d*$/, "ALLOWED_GITHUB_USER_ID must be a numeric GitHub user id")
    .transform(Number),
});

export type AuthConfig = {
  githubClientId: string;
  githubClientSecret: string;
  sessionSecret: string;
  allowedGithubUserId: number;
  /** Mark cookies Secure; on in production, off for plain-HTTP local development. */
  secureCookies: boolean;
};

export function loadAuthConfig(env: Record<string, string | undefined> = process.env): AuthConfig {
  const result = authEnvSchema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues.map(
      (issue) => `${issue.path.join(".")}: ${issue.message}`,
    );
    throw new Error(`Invalid auth environment: ${problems.join("; ")}`);
  }
  return {
    githubClientId: result.data.GITHUB_CLIENT_ID,
    githubClientSecret: result.data.GITHUB_CLIENT_SECRET,
    sessionSecret: result.data.SESSION_SECRET,
    allowedGithubUserId: result.data.ALLOWED_GITHUB_USER_ID,
    secureCookies: env.NODE_ENV === "production",
  };
}

const minutes = z.coerce
  .number()
  .int()
  .min(1)
  .max(24 * 60)
  .default(20);

/** How often to fetch sources: FETCH_INTERVAL_MINUTES, 20 when unset. */
export function fetchIntervalMinutes(env: NodeJS.ProcessEnv = process.env): number {
  const parsed = minutes.safeParse(env.FETCH_INTERVAL_MINUTES);
  if (!parsed.success) {
    throw new Error("FETCH_INTERVAL_MINUTES must be a whole number of minutes from 1 to 1440");
  }
  return parsed.data;
}

/** Voyage AI API key for article embeddings; unset or blank means articles are not embedded. */
export function voyageApiKey(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env.VOYAGE_API_KEY?.trim() || undefined;
}
