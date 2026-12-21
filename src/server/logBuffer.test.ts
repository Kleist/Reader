import { describe, expect, it } from "vitest";
import { createLogBuffer } from "./logBuffer.ts";

function silentSink() {
  const seen: unknown[][] = [];
  const push = (...args: unknown[]) => {
    seen.push(args);
  };
  return { sink: { info: push, warn: push, error: push }, seen };
}

describe("createLogBuffer", () => {
  it("passes lines on to the sink and keeps them, newest first", () => {
    const { sink, seen } = silentSink();
    let tick = 0;
    const logs = createLogBuffer(sink, 10, () => new Date(Date.UTC(2026, 11, 21, 0, 0, tick++)));
    logs.log.info("fetch: %d new", 3);
    logs.log.error("rank: failed:", new Error("boom"));

    expect(seen).toHaveLength(2);
    const [latest, first] = logs.entries();
    expect(first).toEqual({
      id: 1,
      at: "2026-12-21T00:00:00.000Z",
      level: "info",
      message: "fetch: 3 new",
    });
    expect(latest?.id).toBe(2);
    expect(latest?.level).toBe("error");
    expect(latest?.message).toContain("rank: failed: Error: boom");
  });

  it("keeps only the latest lines", () => {
    const logs = createLogBuffer(silentSink().sink, 3);
    for (let i = 1; i <= 5; i++) logs.log.warn(`line ${i}`);
    expect(logs.entries().map((e) => e.message)).toEqual(["line 5", "line 4", "line 3"]);
  });

  it("cuts very long messages", () => {
    const logs = createLogBuffer(silentSink().sink);
    logs.log.info("x".repeat(10_000));
    expect(logs.entries()[0]?.message.length).toBeLessThan(4100);
  });
});
