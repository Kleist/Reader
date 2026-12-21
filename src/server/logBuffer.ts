import { format } from "node:util";
import type { LogEntry } from "../shared/logs.ts";

/** The most lines kept: enough for several scheduled runs, small enough to send whole. */
export const LOG_LIMIT = 1000;

/** Longer messages (a long stack trace) are cut to this many characters. */
const MESSAGE_LIMIT = 4000;

type Sink = Pick<Console, "info" | "warn" | "error">;

export type LogBuffer = {
  /** Logs to the sink (stdout, so Fly keeps it) and remembers the line. */
  log: Sink;
  /** The remembered lines, newest first. */
  entries(): LogEntry[];
};

/**
 * Keeps the server's recent log lines in memory, so the owner can read them
 * in the app. They are lost on restart; Fly's own logs keep everything.
 */
export function createLogBuffer(
  sink: Sink,
  limit = LOG_LIMIT,
  now: () => Date = () => new Date(),
): LogBuffer {
  const lines: LogEntry[] = [];
  let nextId = 1;
  const record =
    (level: LogEntry["level"]) =>
    (...args: unknown[]) => {
      sink[level](...args);
      const message = format(...args);
      lines.push({
        id: nextId++,
        at: now().toISOString(),
        level,
        message: message.length > MESSAGE_LIMIT ? `${message.slice(0, MESSAGE_LIMIT)}…` : message,
      });
      if (lines.length > limit) lines.splice(0, lines.length - limit);
    };
  return {
    log: { info: record("info"), warn: record("warn"), error: record("error") },
    entries: () => [...lines].reverse(),
  };
}
