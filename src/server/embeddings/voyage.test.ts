import { describe, expect, it } from "vitest";
import { EMBEDDING_DIMENSIONS } from "../../db/schema.ts";
import type { Fetch } from "../fetchers/http.ts";
import { createVoyageEmbed, EmbedRejectedError, VOYAGE_MODEL } from "./voyage.ts";

const vector = (value: number) => Array.from({ length: EMBEDDING_DIMENSIONS }, () => value);

function fakeFetch(response: () => Response) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const fetchFn: Fetch = async (input, init) => {
    calls.push({ url: String(input), init });
    return response();
  };
  return { fetchFn, calls };
}

describe("createVoyageEmbed", () => {
  it("asks for document embeddings of the stored size and returns them in input order", async () => {
    const { fetchFn, calls } = fakeFetch(() =>
      Response.json({
        data: [
          { index: 1, embedding: vector(0.2) },
          { index: 0, embedding: vector(0.1) },
        ],
      }),
    );
    const embeddings = await createVoyageEmbed("test-key", fetchFn)(["first", "second"]);
    expect(embeddings.map((e) => e[0])).toEqual([0.1, 0.2]);

    expect(calls[0]?.url).toBe("https://api.voyageai.com/v1/embeddings");
    const headers = new Headers(calls[0]?.init?.headers);
    expect(headers.get("authorization")).toBe("Bearer test-key");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      model: VOYAGE_MODEL,
      input: ["first", "second"],
      input_type: "document",
      output_dimension: EMBEDDING_DIMENSIONS,
    });
  });

  it("makes no request for no texts", async () => {
    const { fetchFn, calls } = fakeFetch(() => Response.json({ data: [] }));
    expect(await createVoyageEmbed("test-key", fetchFn)([])).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it("fails on an error response, with its status", async () => {
    const { fetchFn } = fakeFetch(() => Response.json({ detail: "Rate limited" }, { status: 429 }));
    await expect(createVoyageEmbed("test-key", fetchFn)(["text"])).rejects.toThrow(
      "Voyage HTTP 429",
    );
  });

  it("marks a refused input as rejected, and caps the logged body", async () => {
    const { fetchFn } = fakeFetch(() => new Response("x".repeat(5000), { status: 400 }));
    const failure = createVoyageEmbed("test-key", fetchFn)(["text"]);
    await expect(failure).rejects.toBeInstanceOf(EmbedRejectedError);
    await expect(failure).rejects.toThrow(/^Voyage HTTP 400: x{200}$/);
  });

  it("does not mark a rate limit as rejected input", async () => {
    const { fetchFn } = fakeFetch(() => new Response("slow down", { status: 429 }));
    const failure = createVoyageEmbed("test-key", fetchFn)(["text"]);
    await expect(failure).rejects.not.toBeInstanceOf(EmbedRejectedError);
  });

  it("rejects embeddings of the wrong size or count", async () => {
    const wrongSize = fakeFetch(() => Response.json({ data: [{ index: 0, embedding: [1, 2] }] }));
    await expect(createVoyageEmbed("k", wrongSize.fetchFn)(["text"])).rejects.toThrow();
    const missing = fakeFetch(() => Response.json({ data: [] }));
    await expect(createVoyageEmbed("k", missing.fetchFn)(["text"])).rejects.toThrow(
      "0 embeddings for 1 texts",
    );
  });
});
