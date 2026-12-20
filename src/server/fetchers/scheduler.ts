import type { Logger } from "./run.ts";

/**
 * Calls `run` now, and again `intervalMs` after each run finishes, so runs never overlap.
 * A run that throws is logged and the schedule carries on. Returns a function that stops
 * the schedule.
 */
export function startScheduler(
  run: () => Promise<void>,
  intervalMs: number,
  log: Logger,
): () => void {
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  const tick = async () => {
    try {
      await run();
    } catch (error) {
      log.error("fetch: run failed:", error);
    }
    if (!stopped) timer = setTimeout(tick, intervalMs);
  };
  tick();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
