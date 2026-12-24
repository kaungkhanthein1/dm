import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { env } from "../config.js";
import { backupBeforeUpgrade } from "./backup.js";
import * as schema from "./schema.js";

const dbPath = resolve(env.DATABASE_PATH);
mkdirSync(dirname(dbPath), { recursive: true });

const sqlite = new Database(dbPath);
sqlite.pragma("journal_mode = WAL");
sqlite.pragma("foreign_keys = ON");

export const db = drizzle(sqlite, { schema });

const JOBS_DDL = `CREATE TABLE jobs (
      id             TEXT PRIMARY KEY,
      tenant_slug    TEXT NOT NULL REFERENCES tenants(slug),
      type           TEXT NOT NULL CHECK (type IN ('research','create','dossier','scout','episode')),
      prompt         TEXT NOT NULL,
      status         TEXT NOT NULL CHECK (status IN
        ('queued','running','awaiting_approval','approved','published',
         'draft','regenerating','completed','archived','failed')),
      input_json     TEXT,
      output_json    TEXT,
      parent_job_id  TEXT,
      error          TEXT,
      created_at     INTEGER NOT NULL,
      updated_at     INTEGER NOT NULL
    )`;

const DOSSIERS_DDL = `CREATE TABLE dossiers (
      id           TEXT PRIMARY KEY,
      job_id       TEXT NOT NULL REFERENCES jobs(id),
      kind         TEXT NOT NULL DEFAULT 'dossier' CHECK (kind IN ('dossier','scout','episode')),
      topic        TEXT NOT NULL,
      language     TEXT NOT NULL CHECK (language IN ('en','my')),
      payload_json TEXT NOT NULL,
      reviewed_at  INTEGER,
      created_at   INTEGER NOT NULL
    )`;

const OTHER_DDL = `
    CREATE TABLE IF NOT EXISTS approvals (
      id                 TEXT PRIMARY KEY,
      job_id             TEXT NOT NULL REFERENCES jobs(id),
      decision           TEXT NOT NULL CHECK (decision IN ('approve','regenerate','draft')),
      decided_by_chat_id TEXT NOT NULL,
      decided_at         INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS research_briefs (
      id         TEXT PRIMARY KEY,
      job_id     TEXT NOT NULL REFERENCES jobs(id),
      topic      TEXT NOT NULL,
      brief_json TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS publications (
      id           TEXT PRIMARY KEY,
      job_id       TEXT NOT NULL REFERENCES jobs(id),
      channel      TEXT NOT NULL,
      adapter      TEXT NOT NULL,
      status       TEXT NOT NULL,
      external_id  TEXT,
      payload_json TEXT,
      error        TEXT,
      published_at INTEGER
    );

    CREATE INDEX IF NOT EXISTS idx_jobs_status  ON jobs(status);
    CREATE INDEX IF NOT EXISTS idx_jobs_created ON jobs(created_at DESC);

    CREATE TABLE IF NOT EXISTS intel_runs (
      id           TEXT PRIMARY KEY,
      tenant_slug  TEXT NOT NULL REFERENCES tenants(slug),
      kind         TEXT NOT NULL CHECK (kind IN ('competitors','ranks','digest')),
      status       TEXT NOT NULL CHECK (status IN ('ok','error')),
      detail       TEXT,
      alerts       INTEGER NOT NULL DEFAULT 0,
      error        TEXT,
      started_at   INTEGER NOT NULL,
      finished_at  INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_intel_runs_kind ON intel_runs(tenant_slug, kind, started_at DESC);

    CREATE TABLE IF NOT EXISTS competitor_snapshots (
      id           TEXT PRIMARY KEY,
      tenant_slug  TEXT NOT NULL REFERENCES tenants(slug),
      name         TEXT NOT NULL,
      url          TEXT NOT NULL,
      hash         TEXT NOT NULL,
      page_text    TEXT,
      text_length  INTEGER NOT NULL,
      changed      INTEGER NOT NULL DEFAULT 0,
      summary      TEXT,
      status       TEXT NOT NULL CHECK (status IN ('ok','error')),
      error        TEXT,
      created_at   INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_snapshots_url ON competitor_snapshots(tenant_slug, url, created_at DESC);

    CREATE TABLE IF NOT EXISTS rank_checks (
      id           TEXT PRIMARY KEY,
      tenant_slug  TEXT NOT NULL REFERENCES tenants(slug),
      keyword      TEXT NOT NULL,
      position     INTEGER,
      results_json TEXT,
      created_at   INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_rank_checks_kw ON rank_checks(tenant_slug, keyword, created_at DESC);

    CREATE INDEX IF NOT EXISTS idx_dossiers_job ON dossiers(job_id);

    CREATE TABLE IF NOT EXISTS llm_usage (
      id                TEXT PRIMARY KEY,
      job_id            TEXT REFERENCES jobs(id),
      model             TEXT NOT NULL,
      prompt_tokens     INTEGER NOT NULL DEFAULT 0,
      completion_tokens INTEGER NOT NULL DEFAULT 0,
      created_at        INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_llm_usage_created ON llm_usage(created_at DESC);

    CREATE TABLE IF NOT EXISTS budget_alerts (
      month      TEXT PRIMARY KEY,
      alerted_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS books (
      id           TEXT PRIMARY KEY,
      tenant_slug  TEXT NOT NULL REFERENCES tenants(slug),
      title        TEXT NOT NULL,
      author       TEXT NOT NULL,
      rights_json  TEXT NOT NULL,
      stage        TEXT NOT NULL DEFAULT 'scouted' CHECK (stage IN
        ('scouted','shortlisted','episode_plan','script_ready','recorded','published')),
      source_url   TEXT NOT NULL,
      scout_rank   INTEGER NOT NULL DEFAULT 0,
      job_id       TEXT REFERENCES jobs(id),
      created_at   INTEGER NOT NULL,
      updated_at   INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_books_tenant_stage ON books(tenant_slug, stage);

    CREATE TABLE IF NOT EXISTS operator_checks (
      id            TEXT PRIMARY KEY,
      tenant_slug   TEXT NOT NULL REFERENCES tenants(slug),
      subject_kind  TEXT NOT NULL CHECK (subject_kind IN ('book','post')),
      subject_id    TEXT NOT NULL,
      item          TEXT NOT NULL,
      result        TEXT NOT NULL CHECK (result IN ('ok','problem','undone')),
      note          TEXT NOT NULL,
      source_url    TEXT,
      checked_by    TEXT NOT NULL,
      checked_at    INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_checks_subject
      ON operator_checks(tenant_slug, subject_kind, subject_id, checked_at);

    CREATE TABLE IF NOT EXISTS book_texts (
      id            TEXT PRIMARY KEY,
      tenant_slug   TEXT NOT NULL REFERENCES tenants(slug),
      book_key      TEXT NOT NULL,
      file_name     TEXT NOT NULL,
      sha256        TEXT NOT NULL,
      edition_note  TEXT NOT NULL,
      text          TEXT NOT NULL,
      chapters_json TEXT NOT NULL,
      created_at    INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_book_texts_book ON book_texts(tenant_slug, book_key, created_at DESC);

    CREATE TABLE IF NOT EXISTS book_notes (
      id           TEXT PRIMARY KEY,
      text_id      TEXT NOT NULL REFERENCES book_texts(id),
      chapter      INTEGER NOT NULL,
      payload_json TEXT NOT NULL,
      model        TEXT NOT NULL,
      created_at   INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_book_notes_chapter ON book_notes(text_id, chapter);

    CREATE TABLE IF NOT EXISTS source_registry (
      tenant_slug     TEXT NOT NULL REFERENCES tenants(slug),
      domain          TEXT NOT NULL,
      tier            TEXT NOT NULL,
      authority_score INTEGER NOT NULL,
      first_seen      INTEGER NOT NULL,
      last_seen       INTEGER NOT NULL,
      times_used      INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (tenant_slug, domain)
    );
`;

/**
 * Rebuild `jobs` when its CHECK constraints predate a newer value
 * (status `archived`, type `dossier`/`scout`/`episode`). SQLite can't ALTER
 * a CHECK, so the table is rebuilt from JOBS_DDL — the established pattern
 * in this file.
 */
function migrateJobsIfNeeded(): void {
  const row = sqlite
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'jobs'")
    .get() as { sql?: string } | undefined;
  if (!row?.sql) return; // not created yet — JOBS_DDL below creates it
  if (jobsCurrent(row.sql)) return;

  console.log("[db] migrating jobs table (status/type CHECK) …");
  sqlite.pragma("foreign_keys = OFF");
  try {
    sqlite.transaction(() => {
      sqlite.exec(`CREATE TABLE jobs_migrated (${JOBS_DDL.replace(/^CREATE TABLE jobs \(/, "")}`);
      sqlite.exec(
        `INSERT INTO jobs_migrated (id, tenant_slug, type, prompt, status, input_json, output_json,
                                    parent_job_id, error, created_at, updated_at)
         SELECT id, tenant_slug, type, prompt, status, input_json, output_json,
                parent_job_id, error, created_at, updated_at FROM jobs`
      );
      sqlite.exec("DROP TABLE jobs");
      sqlite.exec("ALTER TABLE jobs_migrated RENAME TO jobs");
    })();
  } finally {
    sqlite.pragma("foreign_keys = ON");
  }
}

/**
 * Rebuild `dossiers` when its schema predates the Phase 4 `kind` column
 * (dossier | scout | episode). Same rebuild pattern as `jobs`.
 */
function migrateDossiersIfNeeded(): void {
  const row = sqlite
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'dossiers'")
    .get() as { sql?: string } | undefined;
  if (!row?.sql) return; // not created yet — DOSSIERS_DDL creates it below
  if (dossiersHaveKind(row.sql)) return; // current

  console.log("[db] migrating dossiers table (adding kind) …");
  sqlite.pragma("foreign_keys = OFF");
  try {
    sqlite.transaction(() => {
      sqlite.exec(`CREATE TABLE dossiers_migrated (${DOSSIERS_DDL.replace(/^CREATE TABLE dossiers \(/, "")}`);
      sqlite.exec(
        `INSERT INTO dossiers_migrated (id, job_id, kind, topic, language, payload_json, created_at)
         SELECT id, job_id, 'dossier', topic, language, payload_json, created_at FROM dossiers`
      );
      sqlite.exec("DROP TABLE dossiers");
      sqlite.exec("ALTER TABLE dossiers_migrated RENAME TO dossiers");
      sqlite.exec("CREATE INDEX IF NOT EXISTS idx_dossiers_job ON dossiers(job_id)");
    })();
  } finally {
    sqlite.pragma("foreign_keys = ON");
  }
}

/**
 * Rebuild `dossiers` when its schema predates the Phase A3 `reviewed_at`
 * column (the narrator-review flag). Same rebuild pattern as above.
 */
function migrateDossiersReviewedAt(): void {
  const row = sqlite
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'dossiers'")
    .get() as { sql?: string } | undefined;
  if (!row?.sql) return; // not created yet — DOSSIERS_DDL creates it below
  if (dossiersHaveReview(row.sql)) return; // current

  console.log("[db] migrating dossiers table (adding reviewed_at) …");
  sqlite.pragma("foreign_keys = OFF");
  try {
    sqlite.transaction(() => {
      sqlite.exec(`CREATE TABLE dossiers_migrated (${DOSSIERS_DDL.replace(/^CREATE TABLE dossiers \(/, "")}`);
      sqlite.exec(
        `INSERT INTO dossiers_migrated (id, job_id, kind, topic, language, payload_json, reviewed_at, created_at)
         SELECT id, job_id, kind, topic, language, payload_json, NULL, created_at FROM dossiers`
      );
      sqlite.exec("DROP TABLE dossiers");
      sqlite.exec("ALTER TABLE dossiers_migrated RENAME TO dossiers");
      sqlite.exec("CREATE INDEX IF NOT EXISTS idx_dossiers_job ON dossiers(job_id)");
    })();
  } finally {
    sqlite.pragma("foreign_keys = ON");
  }
}

// What counts as current. The migrations and the backup before them ask the same questions.
const jobsCurrent = (sql: string): boolean =>
  ["'archived'", "'dossier'", "'scout'", "'episode'"].every((v) => sql.includes(v));
const dossiersHaveKind = (sql: string): boolean => sql.includes("'scout'");
const dossiersHaveReview = (sql: string): boolean => sql.includes("reviewed_at");

/** Tables initDb() would add or rebuild in a database that is already in use. */
function pendingUpgrade(): string[] {
  const rows = sqlite.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string; sql: string }>;
  const have = new Map(rows.map((r) => [r.name, r.sql]));
  const jobs = have.get("jobs");
  if (!jobs) return []; // a new database: nothing to lose
  const dossiers = have.get("dossiers");
  const wanted = ["tenants", "dossiers", ...[...OTHER_DDL.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map((m) => m[1]!)];
  return [
    ...(jobsCurrent(jobs) ? [] : ["jobs"]),
    ...(dossiers && !(dossiersHaveKind(dossiers) && dossiersHaveReview(dossiers)) ? ["dossiers"] : []),
    ...wanted.filter((t) => !have.has(t)),
  ];
}

/**
 * Idempotent bootstrap: create tables if they don't exist yet, migrate
 * older CHECK constraints, keep indices in sync.
 */
export function initDb(): void {
  // Before anything is changed. If the copy cannot be made this throws, and
  // the database stays as it was.
  const pending = pendingUpgrade();
  if (pending.length) {
    console.log(`[db] backup before upgrade saved: ${backupBeforeUpgrade(sqlite, dbPath)} (changing: ${pending.join(", ")})`);
  }

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS tenants (
      slug        TEXT PRIMARY KEY,
      name        TEXT NOT NULL,
      config_path TEXT NOT NULL,
      created_at  INTEGER NOT NULL
    );
  `);

  migrateJobsIfNeeded();

  const exists = sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'jobs'")
    .get();
  if (!exists) {
    sqlite.exec(`CREATE TABLE IF NOT EXISTS ${JOBS_DDL.slice("CREATE TABLE ".length)}`);
  }

  sqlite.exec(`CREATE TABLE IF NOT EXISTS ${DOSSIERS_DDL.slice("CREATE TABLE ".length)}`);
  sqlite.exec(OTHER_DDL);
  migrateDossiersIfNeeded();
  migrateDossiersReviewedAt();
}
