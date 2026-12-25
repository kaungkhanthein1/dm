/**
 * The live site on Elastic Beanstalk: the dashboard only, and only to read. No bot, no
 * schedule, no AI and no keys. It fetches the copy that `npm run live` sent, and looks
 * for a newer one every five minutes.
 */
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { promisify } from "node:util";
import { env } from "./config.js";
import { initDb } from "./db/client.js";
import { liveAddress } from "./live/address.js";
import { OUTPUT_ROOT } from "./render/renderer.js";
import { dashboardEnabled } from "./web/auth.js";
import { createHandler } from "./web/server.js";
import { copyFrom } from "./web/view.js";

if (env.VIEW_ONLY !== "yes") {
  console.error("The live site only runs with VIEW_ONLY=yes.");
  process.exit(1);
}
const run = promisify(execFile);
const aws = (...args: string[]) => run("aws", args, { timeout: 240_000, maxBuffer: 8_000_000 });
let copyError = false;

async function fetchCopy(): Promise<void> {
  const from = await liveAddress(aws);
  const { stdout } = await aws("s3", "cp", `${from}/live.json`, "-");
  const at = String((JSON.parse(stdout) as { at: string }).at);
  if (at === copyFrom()) return;
  await aws("s3", "sync", from, OUTPUT_ROOT, "--delete", "--exclude", "live.json", "--only-show-errors");
  // Last, so a copy that stopped halfway is fetched again.
  writeFileSync(join(OUTPUT_ROOT, "live.json"), stdout);
  console.log(`[live] copy from ${at} is on the site`);
}
async function check(): Promise<void> {
  try {
    await fetchCopy();
    copyError = false;
  } catch (err) {
    copyError = true;
    console.error("[live] the copy could not be fetched. The site keeps the one it has:", err instanceof Error ? err.message.split("\n").slice(0, 3).join(" ") : err);
  }
  setTimeout(() => void check(), 5 * 60_000);
}

mkdirSync(OUTPUT_ROOT, { recursive: true });
initDb(); // empty: the pages read it, the live site never fills it
if (!dashboardEnabled()) console.error("[live] DASHBOARD_PASSWORD is not set, so nobody can sign in.");
const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
const handler = createHandler(() => ({ version, copy: copyFrom() || "none", ...(copyError ? { copyError: true } : {}) }));
createServer((req, res) => void handler(req, res)).listen(env.PORT, () => console.log(`[live] reading only, on :${env.PORT}`));
void check();
process.on("SIGTERM", () => process.exit(0));
