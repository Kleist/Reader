import type { Db, Tx } from "./client.ts";

class Rollback extends Error {}

/** Runs `fn` in a transaction that is always rolled back, so tests leave no rows behind. */
export async function inRollback(db: Db, fn: (tx: Tx) => Promise<void>): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      await fn(tx);
      throw new Rollback();
    });
  } catch (error) {
    if (!(error instanceof Rollback)) throw error;
  }
}
