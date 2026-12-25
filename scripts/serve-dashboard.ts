/**
 * Serve just the dashboard locally — no Telegram bot, no scheduler, no LLM.
 * Reads the real local database, so it shows whatever this machine has.
 * The team works from here when the operator presses its button, or every morning when
 * they switched that on. Its model is the free one on this computer (src/team/engine.ts).
 *
 * Usage: npm run dashboard   → http://localhost:3210
 */
import { createServer } from "node:http";
import { initDb } from "../src/db/client.js";
import { jobsOf, runTeam } from "../src/team/crew.js";
import { atWork, dueToday } from "../src/team/log.js";
import { listTenants } from "../src/tenants/loader.js";
import { createHandler } from "../src/web/server.js";

initDb();

const handler = createHandler(() => ({
  ok: true,
  bot: "local preview — bot not running here",
  chromium: "n/a",
  tenants: ["co-define"],
  uptimeSec: Math.round(process.uptime()),
}));

// Listens on this Mac only: a page connected here can be posted to.
const port = Number(process.env.PREVIEW_PORT ?? 3210);
createServer((req, res) => {
  void handler(req, res);
}).listen(port, "127.0.0.1", () => {
  console.log(`\n🖥  dashboard preview → http://localhost:${port}`);
  console.log(`   password: ${process.env.DASHBOARD_PASSWORD}\n`);
});

/** Every morning, only where it was switched on. A closed Mac does it when it opens again. */
async function morning(): Promise<void> {
  if (new Date().getHours() < 8) return;
  for (const ws of listTenants()) {
    if (atWork()) return;
    if (dueToday(ws) && jobsOf(ws).jobs.length) await runTeam(ws, (line) => console.log(`[team] ${line}`));
  }
}
const check = (): void => void morning().catch((err) => console.error("[team] the morning work did not start:", err));
check();
setInterval(check, 10 * 60_000);
