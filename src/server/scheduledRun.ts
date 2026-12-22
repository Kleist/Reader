import type { Executor } from "../db/client.ts";
import { embedPendingArticles } from "./embeddings/run.ts";
import type { Embed } from "./embeddings/voyage.ts";
import { findSuggestions } from "./explore/findSuggestions.ts";
import type { Fetch } from "./fetchers/http.ts";
import { fetchAllSources, type Logger } from "./fetchers/run.ts";
import { retrainIfStale } from "./ranking/train.ts";

export type Embedding = { embed: Embed; model: string };

/**
 * One scheduled run: fetch every source, embed what is new, retrain the
 * preference model if there are new swipes, so the next queue load is ranked
 * with all of them, then look for new sites to suggest in Explore. Without
 * `embedding` (no API key) nothing is embedded or trained. A failed step is
 * logged as such and does not undo the steps before it.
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
    if (embedding) {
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
    }
    // Last, because it visits unknown sites, which can be slow.
    try {
      await findSuggestions(db, fetchFn, log);
    } catch (error) {
      log.error("explore: run failed:", error);
    }
  };
}
