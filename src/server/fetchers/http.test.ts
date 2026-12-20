import { describe, expect, it, vi } from "vitest";
import { type Fetch, httpGet, USER_AGENT } from "./http.ts";

describe("httpGet", () => {
  it("sends a descriptive User-Agent", async () => {
    const fetchFn = vi.fn<Fetch>(async () => new Response("ok"));
    await httpGet(fetchFn, "https://example.com/feed", { Accept: "application/xml" });
    const headers = new Headers(fetchFn.mock.calls[0]?.[1]?.headers);
    expect(headers.get("User-Agent")).toBe(USER_AGENT);
    expect(headers.get("Accept")).toBe("application/xml");
  });

  it("throws on an error status", async () => {
    const fetchFn: Fetch = async () => new Response("Forbidden", { status: 403 });
    await expect(httpGet(fetchFn, "https://example.com/feed")).rejects.toThrow(/^HTTP 403$/);
  });
});
