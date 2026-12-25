/**
 * The live site can be read and nothing else. Runs on a made-up workspace.
 * Usage: npm run test:live
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "dm-live-test-"));
Object.assign(process.env, { VIEW_ONLY: "yes", OUTPUT_DIR: root, DATABASE_PATH: join(root, "x.db"), DASHBOARD_PASSWORD: "only-in-this-test", TELEGRAM_BOT_TOKEN: "", TELEGRAM_ADMIN_CHAT_ID: "", LLM_API_KEY: "" });
let passed = 0, failed = 0;
const check = (name: string, ok: boolean, got?: unknown): void => { if (ok) passed++; else { failed++; console.log(`❌ ${name}`, got ?? ""); } };

const { initDb } = await import("../src/db/client.js");
const { createHandler } = await import("../src/web/server.js");
initDb();
const handler = createHandler(() => ({ copy: "x" }));
const server = createServer((q, r) => void handler(q, r));
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const login = await fetch(`${at}/login`, { method: "POST", redirect: "manual", body: new URLSearchParams({ password: "only-in-this-test" }) });
const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0]!;
const get = async (path: string, init: RequestInit = {}): Promise<{ code: number; text: string }> => { const r = await fetch(at + path, { redirect: "manual", ...init, headers: { cookie, ...init.headers } }); return { code: r.status, text: await r.text() }; };

try {
  check("it starts without any bot or AI key, and signs in", login.status === 302 && cookie.length > 20);
  check("before a copy arrives it says so", (await get("/")).text.includes("npm run live"));

  const stories = join(root, "co-define", "stories");
  mkdirSync(join(stories, "demo", "posts"), { recursive: true });
  writeFileSync(join(stories, "home.yaml"), "goal: Goal\nheadline: It arrived\n");
  writeFileSync(join(stories, "demo", "story.yaml"), "title: Demo story\nline: One line.\nwho: For shops.\nrank: 1\nquestions: [{ id: may, ask: May you?, permission: true }]\ncan: [It works.]\nwebsite: { text: A page. }\noffer: { text: A page. }\ndemo: { text: A page. }\n");
  writeFileSync(join(stories, "demo", "posts", "linkedin.md"), "---\npictures:\n  - alt: A picture\n    scene: {\"kind\": \"flow\", \"from\": [{\"icon\": \"file\", \"text\": \"A file\"}], \"to\": {\"icon\": \"check\", \"text\": \"A list\"}}\n---\n\n### Post\n\nA line to read.\n\n### Picture\n\nOne\n**two**\n");
  writeFileSync(join(stories, "enquiries.jsonl"), "");
  writeFileSync(join(root, "live.json"), '{"at":"2026-01-01T10:00:00.000Z"}');
  const before = readdirSync(root, { recursive: true }).length;

  const home = await get("/"), post = await get("/stories/demo/linkedin");
  check("the copy shows at once, with its time", home.text.includes("It arrived") && home.text.includes("sent 1 January at 10:00") , home.text.match(/view-only[^<]*/)?.[0]);
  check("a post can be read", post.code === 200 && post.text.includes("A line to read."), post.code);
  for (const [name, page] of [["home", home], ["post", post], ["story", await get("/stories/demo")], ["plan", await get("/plan")], ["ready", await get("/ready")]] as const) {
    check(`${name}: no form, edit switch or link that cannot work`, page.code === 200 && !/<form\b/.test(page.text) && !page.text.includes("data-edit") && !/href="\/(team|connect|enquiries|help|library|jobs)/.test(page.text), page.code);
  }
  for (const path of ["/enquiries", "/team", "/connect", "/jobs", "/library", "/help", "/connect/facebook/back"]) check(`${path} is closed`, (await get(path)).code === 404);
  for (const path of ["/plan/demo", "/stories/demo/linkedin", "/stories/demo/linkedin/edit", "/stories/demo/answers", "/team", "/enquiries", "/connect/facebook/post", "/ready/x/1/recording"]) check(`POST ${path} is refused`, (await get(path, { method: "POST", body: new URLSearchParams({ action: "approve" }) })).code === 403);
  check("nothing was written", readdirSync(root, { recursive: true }).length === before && readFileSync(join(stories, "enquiries.jsonl"), "utf8") === "");
  check("without the password nothing is shown", !(await (await fetch(`${at}/`)).text()).includes("It arrived") && (await fetch(`${at}/plan`, { redirect: "manual" })).status === 302);
  check("health says little", JSON.stringify(await (await fetch(`${at}/health`)).json()) === '{"ok":true,"copy":"x"}');
} finally {
  server.close();
  rmSync(root, { recursive: true });
}
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
