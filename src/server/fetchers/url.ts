import { z } from "zod";

const httpUrlSchema = z.url({ protocol: /^https?$/ });

/** `raw` if it is an absolute http(s) URL, else null: feeds can carry `javascript:` links. */
export function httpUrl(raw: string | undefined): string | null {
  const parsed = httpUrlSchema.safeParse(raw?.trim());
  return parsed.success ? parsed.data : null;
}
