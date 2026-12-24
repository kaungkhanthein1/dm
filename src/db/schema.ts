import { sqliteTable, text, integer, primaryKey, uniqueIndex } from "drizzle-orm/sqlite-core";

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

export const jobType = ["research", "create", "dossier", "scout", "episode"] as const;
export type JobType = (typeof jobType)[number];

/** Tier A: scheduled intelligence runs (competitor watch, ranks, digest). */
export const intelKind = ["competitors", "ranks", "digest"] as const;
export type IntelKind = (typeof intelKind)[number];

export const intelStatus = ["ok", "error"] as const;
export type IntelStatus = (typeof intelStatus)[number];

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

export const sourceRegistry = sqliteTable(
  "source_registry",
  {
    tenantSlug: text("tenant_slug")
      .notNull()
      .references(() => tenants.slug),
    domain: text("domain").notNull(),
    /** Policy tier name at last sight ("unlisted" when not in any tier). */
    tier: text("tier").notNull(),
    /** Deterministic score 0–100 (pure function — never LLM-assigned). */
    authorityScore: integer("authority_score").notNull(),
    firstSeen: integer("first_seen", { mode: "timestamp_ms" }).notNull(),
    lastSeen: integer("last_seen", { mode: "timestamp_ms" }).notNull(),
    /** How many briefs cited this domain. */
    timesUsed: integer("times_used").notNull().default(0),
  },
  (t) => ({ pk: primaryKey({ columns: [t.tenantSlug, t.domain] }) })
);

/** Phase 3/4: dossiers, book scouts and episode plans share one store. */
export const dossiers = sqliteTable("dossiers", {
  id: text("id").primaryKey(),
  jobId: text("job_id")
    .notNull()
    .references(() => jobs.id),
  /** What this row is: presentation dossier | book scout | episode plan. */
  kind: text("kind", { enum: ["dossier", "scout", "episode"] })
    .notNull()
    .default("dossier"),
  topic: text("topic").notNull(),
  /** Narrative language (en | my); citations keep their original language. */
  language: text("language", { enum: ["en", "my"] }).notNull(),
  payloadJson: text("payload_json").notNull(),
  /** Set by Telegram /reviewed — drops the "needs narrator review" banner. */
  reviewedAt: integer("reviewed_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

export type Tenant = typeof tenants.$inferSelect;
export type Job = typeof jobs.$inferSelect;
export type Approval = typeof approvals.$inferSelect;
export type ResearchBriefRow = typeof researchBriefs.$inferSelect;
export type Publication = typeof publications.$inferSelect;

export const intelRuns = sqliteTable("intel_runs", {
  id: text("id").primaryKey(),
  tenantSlug: text("tenant_slug")
    .notNull()
    .references(() => tenants.slug),
  kind: text("kind", { enum: intelKind }).notNull(),
  status: text("status", { enum: intelStatus }).notNull(),
  detail: text("detail"),
  alerts: integer("alerts").notNull().default(0),
  error: text("error"),
  startedAt: integer("started_at", { mode: "timestamp_ms" }).notNull(),
  finishedAt: integer("finished_at", { mode: "timestamp_ms" }).notNull(),
});

export const competitorSnapshots = sqliteTable("competitor_snapshots", {
  id: text("id").primaryKey(),
  tenantSlug: text("tenant_slug")
    .notNull()
    .references(() => tenants.slug),
  name: text("name").notNull(),
  url: text("url").notNull(),
  hash: text("hash").notNull(),
  /** Extracted page text (capped) — kept so the next run can diff for real. */
  pageText: text("page_text"),
  textLength: integer("text_length").notNull(),
  changed: integer("changed", { mode: "boolean" }).notNull().default(false),
  summary: text("summary"),
  status: text("status", { enum: intelStatus }).notNull(),
  error: text("error"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

export const rankChecks = sqliteTable("rank_checks", {
  id: text("id").primaryKey(),
  tenantSlug: text("tenant_slug")
    .notNull()
    .references(() => tenants.slug),
  keyword: text("keyword").notNull(),
  /** 1-based position of the tenant's own site, null = not in the top N. */
  position: integer("position"),
  /** Top results as JSON [{title,url}] — who is above you right now. */
  resultsJson: text("results_json"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

/**
 * Phase C: one row per LLM call that reported token usage — the raw material
 * for month-to-date cost on the Today page. `jobId` is null for calls made
 * outside a job (intent routing, intel).
 */
export const llmUsage = sqliteTable("llm_usage", {
  id: text("id").primaryKey(),
  jobId: text("job_id").references(() => jobs.id),
  model: text("model").notNull(),
  promptTokens: integer("prompt_tokens").notNull().default(0),
  completionTokens: integer("completion_tokens").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

/**
 * Phase C: budget alerts that already went out, keyed by "YYYY-MM" — the
 * monthly cap alerts exactly once per month, not once per LLM call.
 */
export const budgetAlerts = sqliteTable("budget_alerts", {
  month: text("month").primaryKey(),
  alertedAt: integer("alerted_at", { mode: "timestamp_ms" }).notNull(),
});

/** Phase D: the Book Shelf's stage ladder — forward-only, one-way at the top. */
export const bookStage = [
  "scouted",
  "shortlisted",
  "episode_plan",
  "script_ready",
  "recorded",
  "published",
] as const;
export type BookStage = (typeof bookStage)[number];

/**
 * Phase D: one row per book the scout found (channel workspaces only).
 * A re-scout updates rights/source/rank in place and NEVER resets `stage`;
 * `script_ready` and beyond are refused in code for commentary-only books.
 */
export const books = sqliteTable("books", {
  id: text("id").primaryKey(),
  tenantSlug: text("tenant_slug")
    .notNull()
    .references(() => tenants.slug),
  title: text("title").notNull(),
  author: text("author").notNull(),
  /** BookRights JSON snapshot — the gate recomputes from this at each step. */
  rightsJson: text("rights_json").notNull(),
  stage: text("stage", { enum: bookStage }).notNull().default("scouted"),
  sourceUrl: text("source_url").notNull(),
  /** Rank in the scout report that last updated this row (for /episode #n). */
  scoutRank: integer("scout_rank").notNull().default(0),
  /** Job that last changed the row (scout job, then episode job). */
  jobId: text("job_id").references(() => jobs.id),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

/**
 * The operator's own checks (/check, /uncheck). Rows are only ever added:
 * the newest row per item counts, and "undone" takes a check back.
 */
export const operatorChecks = sqliteTable("operator_checks", {
  id: text("id").primaryKey(),
  tenantSlug: text("tenant_slug")
    .notNull()
    .references(() => tenants.slug),
  subjectKind: text("subject_kind", { enum: ["book", "post"] }).notNull(),
  /** Book key (title + author) or create-job id. */
  subjectId: text("subject_id").notNull(),
  item: text("item").notNull(),
  result: text("result", { enum: ["ok", "problem", "undone"] }).notNull(),
  note: text("note").notNull(),
  sourceUrl: text("source_url"),
  checkedBy: text("checked_by").notNull(),
  checkedAt: integer("checked_at", { mode: "timestamp_ms" }).notNull(),
});

/** The text of one edition of a book, as the operator sent it. */
export const bookTexts = sqliteTable("book_texts", {
  id: text("id").primaryKey(),
  tenantSlug: text("tenant_slug")
    .notNull()
    .references(() => tenants.slug),
  /** Title + author key, as in operator_checks. */
  bookKey: text("book_key").notNull(),
  fileName: text("file_name").notNull(),
  sha256: text("sha256").notNull(),
  /** The operator's edition check when they sent the file. */
  editionNote: text("edition_note").notNull(),
  text: text("text").notNull(),
  chaptersJson: text("chapters_json").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

/** One finished chapter summary per row, so a stopped run loses nothing. Chapter 0 = core concepts. */
export const bookNotes = sqliteTable(
  "book_notes",
  {
    id: text("id").primaryKey(),
    textId: text("text_id")
      .notNull()
      .references(() => bookTexts.id),
    chapter: integer("chapter").notNull(),
    payloadJson: text("payload_json").notNull(),
    model: text("model").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => ({ onePerChapter: uniqueIndex("idx_book_notes_chapter").on(t.textId, t.chapter) })
);

export type BookRow = typeof books.$inferSelect;

export type IntelRun = typeof intelRuns.$inferSelect;
export type CompetitorSnapshot = typeof competitorSnapshots.$inferSelect;
export type RankCheck = typeof rankChecks.$inferSelect;
export type DossierRow = typeof dossiers.$inferSelect;
