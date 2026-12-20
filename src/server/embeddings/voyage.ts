import { z } from "zod";
import { EMBEDDING_DIMENSIONS } from "../../db/schema.ts";
import type { Fetch } from "../fetchers/http.ts";

/** Multilingual (Danish and English), 200M free tokens, then $0.02 per million. */
export const VOYAGE_MODEL = "voyage-4-lite";

const ENDPOINT = "https://api.voyageai.com/v1/embeddings";
const TIMEOUT_MS = 60_000;

const responseSchema = z.object({
  data: z.array(
    z.object({
      index: z.number().int().nonnegative(),
      embedding: z.array(z.number()).length(EMBEDDING_DIMENSIONS),
    }),
  ),
});

/**
 * Turns texts into embeddings, one per text, in the same order. Rejects with
 * EmbedRejectedError when the model refuses the input itself (as opposed to
 * a network, quota or server problem), so the caller can find the bad text.
 */
export type Embed = (texts: readonly string[]) => Promise<number[][]>;

export class EmbedRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EmbedRejectedError";
  }
}

/** Statuses that mean the request's input was refused; retrying it unchanged fails again. */
const INPUT_REJECTED = new Set([400, 413, 422]);

/** An Embed over Voyage AI's embeddings API, for documents (articles). */
export function createVoyageEmbed(apiKey: string, fetchFn: Fetch): Embed {
  return async (texts) => {
    if (texts.length === 0) return [];
    const response = await fetchFn(ENDPOINT, {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: VOYAGE_MODEL,
        input: texts,
        input_type: "document",
        output_dimension: EMBEDDING_DIMENSIONS,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      // The start of the body explains the failure (bad key, rate limit). Capped, because a
      // validation error could quote article text into the logs.
      const message = `Voyage HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`;
      throw INPUT_REJECTED.has(response.status)
        ? new EmbedRejectedError(message)
        : new Error(message);
    }
    const { data } = responseSchema.parse(await response.json());
    if (data.length !== texts.length) {
      throw new Error(`Voyage returned ${data.length} embeddings for ${texts.length} texts`);
    }
    const ordered = [...data].sort((a, b) => a.index - b.index);
    return ordered.map((item) => item.embedding);
  };
}
