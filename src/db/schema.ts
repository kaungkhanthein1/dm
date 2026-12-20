import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";

export const jobStatus = [
  "queued",
  "running",
  "awaiting_approval",
  "approved",
  "published",
  "draft",
  "regenerating",
  "completed",
  "archived",
  "failed",
] as const;
export type JobStatus = (typeof jobStatus)[number];

export const jobType = ["research", "create"] as const;
export type JobType = (typeof jobType)[number];

export const tenants = sqliteTable("tenants", {
  slug: text("slug").primaryKey(),
  name: text("name").notNull(),
  configPath: text("config_path").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

export const jobs = sqliteTable("jobs", {
  id: text("id").primaryKey(),
  tenantSlug: text("tenant_slug")
    .notNull()
    .references(() => tenants.slug),
  type: text("type", { enum: jobType }).notNull(),
  prompt: text("prompt").notNull(),
  status: text("status", { enum: jobStatus }).notNull(),
  inputJson: text("input_json"),
  outputJson: text("output_json"),
  parentJobId: text("parent_job_id"),
  error: text("error"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

export const approvals = sqliteTable("approvals", {
  id: text("id").primaryKey(),
  jobId: text("job_id")
    .notNull()
    .references(() => jobs.id),
  decision: text("decision", {
    enum: ["approve", "regenerate", "draft"],
  }).notNull(),
  decidedByChatId: text("decided_by_chat_id").notNull(),
  decidedAt: integer("decided_at", { mode: "timestamp_ms" }).notNull(),
});

export const researchBriefs = sqliteTable("research_briefs", {
  id: text("id").primaryKey(),
  jobId: text("job_id")
    .notNull()
    .references(() => jobs.id),
  topic: text("topic").notNull(),
  briefJson: text("brief_json").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

export const publications = sqliteTable("publications", {
  id: text("id").primaryKey(),
  jobId: text("job_id")
    .notNull()
    .references(() => jobs.id),
  channel: text("channel").notNull(),
  adapter: text("adapter").notNull(),
  status: text("status").notNull(),
  externalId: text("external_id"),
  payloadJson: text("payload_json"),
  error: text("error"),
  publishedAt: integer("published_at", { mode: "timestamp_ms" }),
});

export type Tenant = typeof tenants.$inferSelect;
export type Job = typeof jobs.$inferSelect;
export type Approval = typeof approvals.$inferSelect;
export type ResearchBriefRow = typeof researchBriefs.$inferSelect;
export type Publication = typeof publications.$inferSelect;
