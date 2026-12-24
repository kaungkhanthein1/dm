/**
 * Manual SQLite backup CLI — writes today's snapshot into BACKUP_DIR (or
 * `<db dir>/backups`) and prunes snapshots older than BACKUP_KEEP_DAYS.
 *
 * Run: npm run backup
 */
import { backupDatabase } from "../src/db/backup.js";

const res = await backupDatabase();
if (res.skipped) {
  console.log(`[backup] already exists for today: ${res.path}`);
} else {
  console.log(`[backup] saved: ${res.path}`);
}
if (res.pruned.length > 0) {
  console.log(`[backup] pruned: ${res.pruned.join(", ")}`);
}
