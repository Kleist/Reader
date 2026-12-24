import type { Executor } from "../db/client.ts";
import { embedPendingArticles } from "./embeddings/run.ts";
import type { Embed } from "./embeddings/voyage.ts";
import { findSites } from "./explore/findSites.ts";
import type { Fetch } from "./fetchers/http.ts";
import { fetchAllSources, type Logger } from "./fetchers/run.ts";
import { retrainIfStale } from "./ranking/train.ts";
import { groupStories } from "./stories.ts";

export type Embedding = { embed: Embed; model: string };

/**
 * One scheduled run: fetch every source, embed what is new, group it into
 * stories, retrain the preference model if there are new swipes, so the next queue load is ranked
 * with all of them, then look for new sites to show in Explore and embed their
 * posts. Without `embedding` (no API key) nothing is embedded or trained,
 * and only identical links share a story. A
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
  const embedPending = async ({ embed, model }: Embedding) => {
    try {
      await embedPendingArticles(db, embed, log, { model, skip });
    } catch (error) {
      log.error("embed: run failed:", error);
    }
  };
  return async () => {
    await fetchAllSources(db, fetchFn, log);
    if (embedding) await embedPending(embedding);
    try {
      await groupStories(db, log);
    } catch (error) {
      log.error("stories: run failed:", error);
    }
    if (embedding) {
      try {
        await retrainIfStale(db, embedding.model, log);
      } catch (error) {
        log.error("rank: training failed:", error);
      }
    }
    // Last, because it visits unknown sites, which can be slow.
    try {
      await findSites(db, fetchFn, log);
    } catch (error) {
      log.error("explore: run failed:", error);
    }
    // The posts just found, so Explore is ranked too.
    if (embedding) await embedPending(embedding);
  };
}
