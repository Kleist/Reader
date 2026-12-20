import type { Executor } from "../db/client.ts";
import { embedPendingArticles } from "./embeddings/run.ts";
import type { Embed } from "./embeddings/voyage.ts";
import type { Fetch } from "./fetchers/http.ts";
import { fetchAllSources, type Logger } from "./fetchers/run.ts";
import { retrainIfStale } from "./ranking/train.ts";

export type Embedding = { embed: Embed; model: string };

/**
 * One scheduled run: fetch every source, embed what is new, then retrain the
 * preference model if there are new swipes, so the next queue load is ranked
 * with all of them. Without `embedding` (no API key) only fetching runs. A
 * failed step is logged as such and does not undo the steps before it.
 */
export function createScheduledRun(
  db: Executor,
  fetchFn: Fetch,
  embedding: Embedding | undefined,
  log: Logger,
) {
  // Kept across runs: articles the model refused are not sent again.
  const skip = new Set<number>();
  return async () => {
    await fetchAllSources(db, fetchFn, log);
    if (!embedding) return;
    try {
      await embedPendingArticles(db, embedding.embed, log, { model: embedding.model, skip });
    } catch (error) {
      log.error("embed: run failed:", error);
    }
    try {
      await retrainIfStale(db, embedding.model, log);
    } catch (error) {
      log.error("rank: training failed:", error);
    }
  };
}
