import { migrate } from "drizzle-orm/postgres-js/migrator";
import { requireEnv } from "../server/env.ts";
import { createDb } from "./client.ts";

const { db, sql } = createDb(requireEnv("DATABASE_URL"));
await migrate(db, { migrationsFolder: "drizzle" });
await sql.end();
console.info("migrations applied");
