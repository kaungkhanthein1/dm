import Database from "better-sqlite3";
import { existsSync, mkdirSync, readdirSync, unlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { env } from "../config.js";

/**
 * Daily online SQLite backup (FACTORY.md Phase G).
 *
 * Uses SQLite's backup API (safe under WAL and concurrent reads/writes —
 * never a raw file copy). Keeps the newest `keepDays` daily snapshots.
 */

const BACKUP_RE = /^dm-agent-(\d{4}-\d{2}-\d{2})\.db$/;

export interface BackupOptions {
  dbPath?: string;
  backupDir?: string;
  keepDays?: number;
  now?: Date;
}

export interface BackupResult {
  path: string;
  skipped: boolean;
  pruned: string[];
}

export function defaultBackupDir(dbPath: string = env.DATABASE_PATH): string {
  return env.BACKUP_DIR
    ? resolve(env.BACKUP_DIR)
    : resolve(dirname(resolve(dbPath)), "backups");
}

export function backupFileName(now: Date = new Date()): string {
  return `dm-agent-${now.toISOString().slice(0, 10)}.db`;
}

export function pruneOldBackups(
  backupDir: string,
  keepDays: number,
  now: Date = new Date()
): string[] {
  if (!existsSync(backupDir)) return [];
  const cutoff = new Date(now.getTime() - keepDays * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const pruned: string[] = [];
  for (const name of readdirSync(backupDir)) {
    const m = name.match(BACKUP_RE);
    if (!m) continue;
    const day = m[1]!;
    if (day < cutoff) {
      unlinkSync(join(backupDir, name));
      pruned.push(name);
    }
  }
  return pruned.sort();
}

export async function backupDatabase(
  opts: BackupOptions = {}
): Promise<BackupResult> {
  const dbPath = resolve(opts.dbPath ?? env.DATABASE_PATH);
  const backupDir = resolve(opts.backupDir ?? defaultBackupDir(dbPath));
  const keepDays = opts.keepDays ?? env.BACKUP_KEEP_DAYS;
  const now = opts.now ?? new Date();

  mkdirSync(backupDir, { recursive: true });
  const dest = join(backupDir, backupFileName(now));

  if (existsSync(dest)) {
    const pruned = pruneOldBackups(backupDir, keepDays, now);
    return { path: dest, skipped: true, pruned };
  }

  const src = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    await src.backup(dest);
  } finally {
    src.close();
  }

  const pruned = pruneOldBackups(backupDir, keepDays, now);
  return { path: dest, skipped: false, pruned };
}

let timer: NodeJS.Timeout | null = null;
let initialTimer: NodeJS.Timeout | null = null;

/** Check once shortly after boot, then every hour so daily backups never slip. */
export function startBackupScheduler(
  log: (msg: string) => void = (m) => console.log(m)
): void {
  if (timer || initialTimer) return;
  const run = async (): Promise<void> => {
    try {
      const res = await backupDatabase();
      if (!res.skipped) {
        log(
          `[backup] saved ${res.path}` +
            (res.pruned.length ? ` (pruned ${res.pruned.length} old)` : "")
        );
      }
    } catch (err) {
      log(
        `[backup] failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  };
  initialTimer = setTimeout(() => {
    initialTimer = null;
    void run();
  }, 15_000);
  initialTimer.unref();
  timer = setInterval(() => void run(), 3_600_000);
  timer.unref();
}

export function stopBackupScheduler(): void {
  if (initialTimer) {
    clearTimeout(initialTimer);
    initialTimer = null;
  }
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
