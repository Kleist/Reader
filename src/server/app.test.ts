import { describe, expect, it } from "vitest";
import { createApp } from "./app.ts";

describe("app", () => {
  it("reports health", async () => {
    const res = await createApp().request("/api/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("returns 404 JSON for unknown API routes", async () => {
    const res = await createApp().request("/api/does-not-exist");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Not found" });
  });
});
