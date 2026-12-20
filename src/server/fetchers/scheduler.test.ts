import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Logger } from "./run.ts";
import { startScheduler } from "./scheduler.ts";

const log = { info: vi.fn<Logger["info"]>(), error: vi.fn<Logger["error"]>() };

describe("startScheduler", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("runs at once, then an interval after each run finishes, never overlapping", async () => {
    let finish = () => {};
    const run = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    const stop = startScheduler(run, 1000, log);
    expect(run).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(5000);
    expect(run).toHaveBeenCalledTimes(1);

    finish();
    await vi.advanceTimersByTimeAsync(999);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(2);

    stop();
    finish();
    await vi.advanceTimersByTimeAsync(5000);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("logs a failed run and keeps the schedule", async () => {
    const run = vi.fn(async () => {
      throw new Error("database down");
    });
    const stop = startScheduler(run, 1000, log);
    await vi.advanceTimersByTimeAsync(1000);
    expect(run).toHaveBeenCalledTimes(2);
    expect(log.error).toHaveBeenCalledWith("fetch: run failed:", expect.any(Error));
    stop();
  });
});
