/**
 * Serve just the dashboard locally — no Telegram bot, no scheduler, no LLM.
 * Reads the real local database, so it shows whatever this machine has.
 *
 * Usage: npm run dashboard   → http://localhost:3210
 */
import { createServer } from "node:http";
import { initDb } from "../src/db/client.js";
import { createHandler } from "../src/web/server.js";

initDb();

const handler = createHandler(() => ({
  ok: true,
  bot: "local preview — bot not running here",
  chromium: "n/a",
  tenants: ["co-define"],
  uptimeSec: Math.round(process.uptime()),
}));

const port = Number(process.env.PREVIEW_PORT ?? 3210);
createServer((req, res) => {
  void handler(req, res);
}).listen(port, () => {
  console.log(`\n🖥  dashboard preview → http://localhost:${port}`);
  console.log(`   password: ${process.env.DASHBOARD_PASSWORD}\n`);
});
