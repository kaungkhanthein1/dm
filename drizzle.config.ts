import { defineConfig } from "drizzle-kit";

/**
 * Schema source of truth is src/db/schema.ts.
 * Phase 1 bootstraps tables idempotently at startup (src/db/client.ts);
 * use `npm run db:generate` when evolving the schema so migrations
 * stay in sync with the bootstrap DDL.
 */
export default defineConfig({
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dialect: "sqlite",
  dbCredentials: {
    url: process.env.DATABASE_PATH ?? "./data/dm-agent.db",
  },
});
