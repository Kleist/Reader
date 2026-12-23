import { describe, expect, it, vi } from "vitest";
import { reloadWhenDeploying } from "./deploying.ts";

const respond = (status: number, headers: Record<string, string> = {}) =>
  vi.fn<typeof fetch>(async () => new Response(null, { status, headers }));

describe("reloadWhenDeploying", () => {
  it("reloads when the server says a new preview is being deployed", async () => {
    const reload = vi.fn();
    const res = await reloadWhenDeploying(
      respond(503, { "x-preview-deploying": "1" }),
      reload,
    )("/api/queue");
    expect(res.status).toBe(503);
    expect(reload).toHaveBeenCalledOnce();
  });

  it("reloads once when several requests get the answer", async () => {
    const reload = vi.fn();
    const wrapped = reloadWhenDeploying(respond(503, { "x-preview-deploying": "1" }), reload);
    await Promise.all([wrapped("/api/queue"), wrapped("/api/sources"), wrapped("/api/me")]);
    expect(reload).toHaveBeenCalledOnce();
  });

  it("leaves other responses alone, a plain 503 included", async () => {
    const reload = vi.fn();
    await reloadWhenDeploying(respond(200), reload)("/api/queue");
    await reloadWhenDeploying(respond(503), reload)("/api/queue");
    expect(reload).not.toHaveBeenCalled();
  });
});
