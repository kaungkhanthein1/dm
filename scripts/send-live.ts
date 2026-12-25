/**
 * Send a copy of the work to the live site. Only stories, books and scripts: no enquiries
 * (people's details), no database, no keys. The live site shows it within five minutes.
 *
 * Usage: npm run live            send it
 *        npm run live -- --look  only list what would be sent or removed
 */
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { liveAddress } from "../src/live/address.js";
import { OUTPUT_ROOT } from "../src/render/renderer.js";
import { listTenants } from "../src/tenants/loader.js";

const look = process.argv.includes("--look");
process.env.AWS_DEFAULT_REGION ||= "ap-southeast-2";
const run = promisify(execFile);
const aws = (...args: string[]) => run("aws", args, { maxBuffer: 32_000_000 });

const PARTS = ["stories", "shows", "packs"];
const KEEP_HOME = ["*enquiries*", "*.DS_Store", "*.lock", "*.tmp"];
try {
  // An empty folder would remove everything from the live site.
  if (!listTenants().some((ws) => PARTS.some((p) => existsSync(join(OUTPUT_ROOT, ws, p))))) throw new Error(`There is no work in ${OUTPUT_ROOT}.`);
  const to = await liveAddress(aws);
  const only = ["--exclude", "*", ...listTenants().flatMap((ws) => PARTS.flatMap((p) => ["--include", `${ws}/${p}/*`])), ...KEEP_HOME.flatMap((x) => ["--exclude", x])];
  const { stdout } = await aws("s3", "sync", OUTPUT_ROOT, to, ...only, "--delete", "--sse", "AES256", "--no-progress", "--no-follow-symlinks", ...(look ? ["--dryrun"] : []));
  const lines = stdout.trim().split("\n").filter(Boolean);
  const sent = lines.filter((l) => l.includes("upload:")).length, gone = lines.filter((l) => l.includes("delete:")).length;
  if (look) {
    console.log(lines.map((l) => l.replace(/ to s3:.*$/, "")).join("\n"));
    console.log(`\nWould send ${sent} files and remove ${gone}. Nothing was sent.`);
  } else {
    // Last: the live site fetches only when this changes, so it never sees half a copy.
    const dir = mkdtempSync(join(tmpdir(), "dm-live-"));
    try {
      writeFileSync(join(dir, "live.json"), JSON.stringify({ at: new Date().toISOString() }));
      await aws("s3", "cp", join(dir, "live.json"), `${to}/live.json`, "--sse", "AES256", "--no-progress");
    } finally {
      rmSync(dir, { recursive: true });
    }
    console.log(`Sent ${sent} files, removed ${gone}. The live site shows it within five minutes.`);
  }
} catch (err) {
  console.error(`Not sent. ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
