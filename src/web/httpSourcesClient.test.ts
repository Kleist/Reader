import { describe, expect, it, vi } from "vitest";
import { SignedOutError } from "../shared/reader.ts";
import { createHttpSourcesClient } from "./httpSourcesClient.ts";

const sampleSource = {
  id: 1,
  kind: "feed" as const,
  title: "Example",
  url: "https://example.com/feed.xml",
  enabled: true,
  lastFetchedAt: null,
};

describe("createHttpSourcesClient", () => {
  it("lists sources", async () => {
    const fetchFn = vi.fn(async () => Response.json({ sources: [sampleSource] }));
    const client = createHttpSourcesClient(fetchFn);
    expect(await client.listSources()).toEqual([sampleSource]);
    expect(fetchFn).toHaveBeenCalledWith("/api/sources");
  });

  it("creates a source", async () => {
    const fetchFn = vi.fn(async () => Response.json({ source: sampleSource }, { status: 201 }));
    const client = createHttpSourcesClient(fetchFn);
    const created = await client.createSource({
      kind: "feed",
      title: "Example",
      url: "https://example.com/feed.xml",
    });
    expect(created).toEqual(sampleSource);
    expect(fetchFn).toHaveBeenCalledWith("/api/sources", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "feed",
        title: "Example",
        url: "https://example.com/feed.xml",
      }),
    });
  });

  it("updates a source and surfaces server error messages", async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ source: { ...sampleSource, enabled: false } }))
      .mockResolvedValueOnce(
        Response.json({ error: "A source with that URL already exists" }, { status: 409 }),
      );
    const client = createHttpSourcesClient(fetchFn);
    expect(await client.updateSource(1, { enabled: false })).toEqual({
      ...sampleSource,
      enabled: false,
    });
    await expect(client.updateSource(1, { url: "https://example.com/dup" })).rejects.toThrow(
      "A source with that URL already exists",
    );
  });

  it("throws SignedOutError on 401", async () => {
    const fetchFn = vi.fn(async () => new Response("nope", { status: 401 }));
    const client = createHttpSourcesClient(fetchFn);
    await expect(client.listSources()).rejects.toBeInstanceOf(SignedOutError);
  });
});
