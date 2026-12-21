import { z } from "zod";

export const logLevels = ["info", "warn", "error"] as const;

/** One line the server logged. */
export const logEntrySchema = z.object({
  /** Counts up from 1 since the server started. */
  id: z.number().int().positive(),
  at: z.iso.datetime({ offset: true }),
  level: z.enum(logLevels),
  message: z.string(),
});
export type LogEntry = z.infer<typeof logEntrySchema>;

/** Body of GET /api/logs: the server's recent log lines, newest first. */
export const logsResponseSchema = z.object({ entries: z.array(logEntrySchema) });
