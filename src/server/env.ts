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
  ALLOWED_GITHUB_LOGIN: z.string().min(1),
});

export type AuthConfig = {
  githubClientId: string;
  githubClientSecret: string;
  sessionSecret: string;
  allowedGithubLogin: string;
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
    allowedGithubLogin: result.data.ALLOWED_GITHUB_LOGIN,
    secureCookies: env.NODE_ENV === "production",
  };
}
