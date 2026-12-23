import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { env } from "../config.js";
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
      type           TEXT NOT NULL CHECK (type IN ('research','create','dossier')),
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

    CREATE TABLE IF NOT EXISTS dossiers (
      id           TEXT PRIMARY KEY,
      job_id       TEXT NOT NULL REFERENCES jobs(id),
      topic        TEXT NOT NULL,
      language     TEXT NOT NULL CHECK (language IN ('en','my')),
      payload_json TEXT NOT NULL,
      created_at   INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_dossiers_job ON dossiers(job_id);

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
 * (status `archived`, type `dossier`). SQLite can't ALTER a CHECK, so the
 * table is rebuilt from JOBS_DDL — the established pattern in this file.
 */
function migrateJobsIfNeeded(): void {
  const row = sqlite
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'jobs'")
    .get() as { sql?: string } | undefined;
  if (!row?.sql) return; // not created yet — JOBS_DDL below creates it
  if (row.sql.includes("'archived'") && row.sql.includes("'dossier'")) return; // current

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
 * Idempotent bootstrap: create tables if they don't exist yet, migrate
 * older CHECK constraints, keep indices in sync.
 */
export function initDb(): void {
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

  sqlite.exec(OTHER_DDL);
}
