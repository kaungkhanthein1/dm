/**
 * The team, with a stand-in model: what code decides, refuses and writes. No real model,
 * no network beyond this computer, and nothing in the real output folder is touched.
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "dm-team-"));
process.env.OUTPUT_DIR = root;
process.env.DATABASE_PATH = join(root, "test.db");
process.env.TELEGRAM_BOT_TOKEN ||= "test";
process.env.TELEGRAM_ADMIN_CHAT_ID ||= "1";
process.env.TEAM_MODEL = "";
process.env.TEAM_PAID = "";
process.env.TEAM_WRITES = "yes";

let failed = 0, passed = 0;
const check = (name: string, ok: boolean, more: unknown = ""): void => {
  if (ok) passed++;
  else {
    failed++;
    console.error(`✗ ${name}`, more);
  }
};

// ── The stand-in ─────────────────────────────────────────────────────────
interface Asked { properties: Record<string, unknown> }
let reply: (shape: Asked, prompt: string, n: number) => unknown = () => ({});
let calls = 0;
const prompts: string[] = [];
const server = createServer((req, res) => {
  res.setHeader("content-type", "application/json");
  if (req.url?.endsWith("/models")) return void res.end(JSON.stringify({ data: [{ id: "text-embedding-x" }, { id: "stand-in" }] }));
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    const b = JSON.parse(body) as { messages: Array<{ content: string }>; response_format: { json_schema: { schema: Asked } } };
    const prompt = b.messages.map((m) => m.content).join("\n");
    prompts.push(prompt);
    res.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(reply(b.response_format.json_schema.schema, prompt, ++calls)) } }] }));
  });
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
process.env.TEAM_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;

const { env } = await import("../src/config.js");
const { openEngine, engineState } = await import("../src/team/engine.js");
const { changeOf, guideOf, voiceFor } = await import("../src/team/learn.js");
const { nextDay } = await import("../src/team/posts.js");
const { postProblems, sceneProblems } = await import("../src/team/checks.js");
const { cutChapters } = await import("../src/team/scripts.js");
const { jobsOf, runTeam } = await import("../src/team/crew.js");
const { atWork, dueToday, freeLock, isDaily, readTeam, setDaily, takeLock } = await import("../src/team/log.js");
const { listStories, readLog } = await import("../src/story/store.js");
const { listPacks } = await import("../src/pack/store.js");
const { listShows, passagesOf, printOf, sectionContent } = await import("../src/show/store.js");
const { findQuote } = await import("../src/pack/quote.js");

try {
  // ── Money and privacy ──
  const real = env.TEAM_BASE_URL;
  (env as { TEAM_BASE_URL: string }).TEAM_BASE_URL = "https://api.example.com/v1";
  check("an address outside this computer is refused without a yes", (await openEngine().then(() => "", (e: Error) => e.message)).includes("TEAM_PAID") && !(await engineState()).ok);
  (env as { TEAM_BASE_URL: string }).TEAM_BASE_URL = real;
  check("the first model that writes is used", (await openEngine()).model === "stand-in");

  // ── What code decides ──
  const e = (before: string, after: string) => ({ at: "2026-12-25T00:00:00Z", pack: "a/facebook", scene: "Post", before, after });
  const edits = [e("one", "1"), e("two", "2"), e("three", "3"), e("colour is", "color is")];
  const l = (name: string, nums: number[], kind: "style" | "spelling" | "only this line" = "style", wrong = "", right = "") => ({ name, rule: "Do it.", edits: nums, kind, wrong, right });
  const g = guideOf([l("Three", [1, 2, 3]), l("Two", [1, 2]), l("Word", [4], "spelling", "colour", "color"), l("Lie", [1], "spelling", "grey", "gray"), l("Ghost", [9]), l("Once", [1], "only this line")], edits);
  check("three edits make a rule, fewer a maybe, a real spelling counts at once", g.always.length === 1 && g.spelling.join() === "- colour → color" && g.maybe.length === 2, g);
  check("the lines in the guide are the owner's own", g.always[0]!.includes("Before: three After: 3"));
  check("what an edit took out is seen by code", changeOf({ before: "One here. Two here.", after: "One here." }).out.join() === "Two here");
  check("a new idea goes on the next Tuesday or Thursday", nextDay(["2027-01-14"], new Date("2026-12-25")) === "2027-01-19" && nextDay([], new Date("2026-12-25")) === "2026-12-29");

  const f = { proof: "It checks 3 files in Excel.", known: "Co-define", sample: "We built a system that checks files for a team in an office.", others: ["This whole sentence was already used in another post before."] };
  const says = (text: string, more: Partial<typeof f> = {}) => postProblems(text, { ...f, ...more }).join(" ");
  check("a copy with a few changed words is still a copy", says("When a cost is missing, it states it and leaves the line for a check.", { others: ["When a cost is missing, it says so and leaves the line for a person."] }).includes("copies"));
  check("a promise needs a proof", says("We guarantee that the system checks files for a team.").includes("promises") && !says("We built a system that never guesses a price for a team.").includes("promises"));
  check("written Burmese is refused", postProblems("စနစ်က ဖိုင်တွေကို စစ်ပေးသည်။", { ...f, sample: "စနစ်က ဖိုင်တွေကို စစ်ပေးတယ်။" }).join().includes("written Burmese"));
  check("a sound post passes", says("We built a system in Excel that checks 3 files for a team.") === "", says("We built a system in Excel that checks 3 files for a team."));
  check("an invented number is refused, also in Burmese digits", says("It saves 40 hours for a team in the office each month.").includes("40") && says("စနစ်က ၄၀ နာရီ သက်သာစေပါတယ် ရုံးအလုပ်တွေအတွက်", { sample: "စနစ်က ဖိုင်တွေကို စစ်ပေးပါတယ် ရုံးအလုပ်တွေအတွက်" }).includes("40"));
  check("an invented name is refused", says("We built this, and Microsoft uses the system in an office.").includes("Microsoft"));
  check("emoji, a copied line, the wrong language and a third script are refused", says("We built a system for the office team 🎉 and it checks files.").includes("emoji") && says("This whole sentence was already used in another post before.").includes("copies") && says("စနစ်က ဖိုင်တွေကို စစ်ပေးပါတယ်").includes("English") && says("We built a system สวัสดี that checks files for a team.").includes("another language"));
  const passage = "He walked down the street and opened the old door. ".repeat(6);
  const scene = "သူက လမ်းအတိုင်း လျှောက်သွားပြီး တံခါးဟောင်းကို ဖွင့်လိုက်တယ်။ အထဲမှာ ဘာမှ မရှိဘူး။";
  check("a scene keeps to Burmese letters and the length of its passage", sceneProblems("တံခါး", scene, passage).length === 0 && sceneProblems("တံခါး", `${scene} Hyde`, passage).join().includes("Hyde") && sceneProblems("တံခါး", "သူ သွားတယ်။", passage).join().includes("leaves out"), sceneProblems("တံခါး", scene, passage));

  const para = (n: number, w: number): string => `Paragraph ${n} begins here with its own words ${Array.from({ length: w }, (_, i) => `w${n}x${i}`).join(" ")} and ends as number ${n}.`;
  const text = Array.from({ length: 12 }, (_, i) => para(i, 90)).join("\n\n");
  const cuts = cutChapters([{ n: 1, text }]);
  check("no passage is lost when a chapter is cut into scenes", cuts.length >= 2 && cuts.map((c) => c.text).join("\n\n") === text && cuts.every((c) => findQuote(text, c.from) && findQuote(text, c.to)), cuts.map((c) => [c.from, c.to]));

  // ── A company, from edits to posts ──
  const co = join(root, "co-define"), stories = join(co, "stories");
  const put = (path: string, body: string): void => { mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, body); };
  const idea = (id: string, extra = ""): void => put(join(stories, id, "story.yaml"), `title: Idea ${id}\nline: One line about ${id}.\nwho: For shops.\nof: shop\nfor: [linkedin]\n${extra}can: [It checks files.]\n`);
  put(join(stories, "home.yaml"), "goal: Goal\nheadline: Headline\n");
  put(join(stories, "shop", "story.yaml"), "title: Shop system\nline: It checks files.\nwho: For shops.\nrank: 1\nquestions: [{ id: may, ask: May you?, permission: true }]\ncan: [It checks files., It lists what it left out., It works by rules.]\nwebsite: { text: A page. }\noffer: { text: A page. }\ndemo: { text: A page. }\n");
  const post = (words: string): string => `---\npictures:\n  - alt: A picture\n    scene: {"kind": "flow", "from": [{"icon": "file", "text": "A file"}], "to": {"icon": "check", "text": "A list"}}\n---\n\n### Post\n\n${words}\n\n### Picture\n\nEvery file\n**gets checked.**\n\nA calm list\n`;
  const first = "A system that checks files for a shop. It works by rules, so the owner knows what to expect.";
  for (const id of ["facebook", "tiktok", "clutch"]) put(join(stories, "shop", "posts", `${id}.md`), post(first));
  put(join(stories, "shop", "posts", "linkedin.md"), post(first));
  idea("one", 'day: "2099-01-06"\n');
  writeFileSync(join(stories, "log.jsonl"), "");
  check("nothing is written before the owner allows the project", jobsOf("co-define").jobs.length === 0, jobsOf("co-define").jobs.map((j) => j.id));
  writeFileSync(join(stories, "log.jsonl"), `${JSON.stringify({ at: "2026-12-25T01:00:00Z", story: "shop", action: "answer", on: "may", note: "yes" })}\n`);
  writeFileSync(join(co, "edits.jsonl"), ["One", "Two", "Three"].map((x, i) => `${JSON.stringify({ at: `2026-12-25T02:00:0${i}Z`, pack: "shop/linkedin", scene: "Post", before: `${x} utilise long`, after: `${x} use` })}\n`).join(""));
  const ids = jobsOf("co-define").jobs.map((j) => j.id);
  check("learning comes first, then what is missing, then a new idea", ids.join() === "learn-linkedin,write-one-linkedin,plan", ids);

  const good = "This shop system checks each file by its rules. Then the owner reads one list of what it left out.";
  const words = (body: string) => ({ text: { Post: body }, pictures: [{ headline: ["Files in,", "one list out"], strong: 2, support: "By fixed rules" }], glass: { kind: "flow", title: "Files", lines: [{ icon: "file", text: "Files" }, { icon: "rules", text: "Rules" }], result: "One list" } });
  let posts = 0;
  reply = (s) => {
    if ("lessons" in s.properties) return { lessons: [l("Plain words", [1, 2, 3]), l("Use", [1], "spelling", "utilise", "use")] };
    if ("text" in s.properties) return words(++posts === 1 ? `${good} It saves 90 hours.` : posts === 2 ? good : "Rules decide here, and a shop owner can utilise the list without asking who made it. It checks files.");
    return { title: "Nothing Left to Guess", line: "The list says what was left out.", who: "For shop owners who check files.", why: "Owners ask about this often." };
  };
  const before = readFileSync(join(stories, "log.jsonl"), "utf8");
  check("the team works through its list", await runTeam("co-define"));
  const done = readTeam("co-define");
  const one = readFileSync(join(stories, "one", "posts", "linkedin.md"), "utf8");
  check("a draft with an invented number goes back, and the next one is saved", one.includes(good) && !one.includes("90") && done.find((d) => d.what.startsWith("Idea one"))?.drafts === 2, done);
  check("the Writer is told what was wrong, and reads what was learned", prompts.some((p) => p.includes("These numbers are in no fact: 90")) && prompts.some((p) => p.includes("You write LinkedIn posts") && p.includes("Plain words")));
  check("the picture is drawn", existsSync(join(stories, "one", "posts")) && listStories("co-define").some((x) => "story" in x && x.id === "one" && x.story.posts.linkedin?.pictures[0]?.scene?.kind === "flow"));
  const made = listStories("co-define").find((x) => x.id === "nothing-left-to-guess");
  check("a new idea stands on real facts, gets the next day, and its post follows", Boolean(made && "story" in made && made.story.can.join() === "It lists what it left out." && made.story.day === "2099-01-08" && made.story.posts.linkedin), [made, done.map((d) => `${d.what}: ${d.why}`)]);
  check("a learned spelling is put right by code", !JSON.stringify(made ?? "").includes("utilise") && voiceFor("co-define", "linkedin").fix("utilise it") === "use it");
  check("the team approves nothing and posts nothing", readFileSync(join(stories, "log.jsonl"), "utf8") === before);
  check("once learned, an edit is not learned again", !jobsOf("co-define").jobs.some((j) => j.id.startsWith("learn")));

  // Every draft refused: nothing saved, the reason kept, the next jobs still done.
  idea("two", 'day: "2099-02-01"\n');
  reply = (s) => ("text" in s.properties ? words(`${good} It saves 90 hours.`) : { lessons: [] });
  await runTeam("co-define");
  const stop = readTeam("co-define").at(-1)!;
  check("after three refused drafts the team stops and says why", stop.result === "stopped" && stop.why.includes("90") && stop.drafts === 3 && !existsSync(join(stories, "two", "posts", "linkedin.md")), stop);

  // Your note: the old version is kept, the glass stays.
  const story = listStories("co-define").find((x) => x.id === "one");
  const print = printOf("story" in story! ? story.story.posts.linkedin : null);
  writeFileSync(join(stories, "log.jsonl"), `${before}${JSON.stringify({ at: "2026-12-26T01:00:00Z", story: "one", action: "change", on: "linkedin", note: "Say it is calm.", print })}\n`);
  rmSync(join(stories, "two"), { recursive: true });
  reply = (s, p) => { if (!p.includes("Say it is calm.")) return {}; const { glass: _g, ...rest } = words(`${good} It is calm.`); return rest; };
  check("a note is a job", jobsOf("co-define").jobs[0]?.id === "change-one-linkedin", jobsOf("co-define").jobs.map((j) => j.id));
  await runTeam("co-define");
  check("the note is done, and the version before it is kept", readFileSync(join(stories, "one", "posts", "linkedin.md"), "utf8").includes("It is calm.") && existsSync(join(co, "team-old")) && !jobsOf("co-define").jobs.some((j) => j.id.startsWith("change")), readTeam("co-define").at(-1));
  check("the log still reads", readLog("co-define").length === 2);

  // A small model writes no sentence. It can still cut.
  (env as { TEAM_WRITES: string }).TEAM_WRITES = "";
  const full = post("Files come in every day. Someone checks each line by hand. The system does that by its rules. It never guesses.\n\nWhich list takes you longest?\n\n#Files #Shop");
  writeFileSync(join(stories, "one", "posts", "linkedin.md"), full);
  const askFor = (note: string): void => {
    const e = listStories("co-define").find((x) => x.id === "one")!;
    writeFileSync(join(stories, "log.jsonl"), `${before}${JSON.stringify({ at: "2026-12-26T02:00:00Z", story: "one", action: "change", on: "linkedin", note, print: printOf("story" in e ? e.story.posts.linkedin : null) })}\n`);
  };
  askFor("Say it is calm.");
  check("a note that needs new words goes to Claude Code", !jobsOf("co-define").jobs.some((j) => j.who === "Writer") && jobsOf("co-define").aside.some((x) => x.what.includes("Your note") && x.why.includes("Claude Code")));
  askFor("Make it shorter. Take the hashtags away.");
  let asked = 0;
  reply = (s) => ("leaveOut" in s.properties ? { leaveOut: ++asked === 1 ? [1] : [2, 4] } : {});
  await runTeam("co-define");
  const cut = readFileSync(join(stories, "one", "posts", "linkedin.md"), "utf8");
  check("a post is made shorter without one new word", asked === 2 && cut.includes("Files come in every day. The system does that by its rules.\n\nWhich list takes you longest?\n") && !cut.includes("#Files"), cut);
  (env as { TEAM_WRITES: string }).TEAM_WRITES = "yes";

  // ── A channel ──
  const shows = join(root, "audiobooks", "shows");
  const chapter = (n: number): string => `Chapter ${n}\n\n${Array.from({ length: 8 }, (_, i) => para(n * 20 + i, 60)).join("\n\n")}`;
  put(join(shows, "tale", "original.txt"), `Start\n\n${chapter(1)}\n\n${chapter(2)}\n`);
  put(join(shows, "tale", "show.yaml"), "title: Tale\ntitleMy: ပုံပြင်\nauthor: A\nlength: Short\npitch: P\nwhy: { verdict: V, reasons: [{ title: T, text: T }] }\nbook: { short: S, chapters: [{ title: One, text: T, heading: Chapter 1 }, { title: Two, text: T, heading: Chapter 2 }], people: [{ name: Hyde, my: ဟိုက်ဒ်, who: W }] }\nplan: { parts: [{ title: One, titleMy: တံခါး, chapters: [1, 2], opens: A door., stops: A key. }] }\n");
  const show = listShows("audiobooks")[0]!;
  if (!("show" in show)) throw new Error(show.error);
  const say = (d: object): string => `${JSON.stringify({ at: "2026-12-25T01:00:00Z", show: "tale", note: "", ...d })}\n`;
  const choose = say({ section: "why", action: "choose", print: "x" });
  writeFileSync(join(shows, "decisions.jsonl"), choose);
  check("no script before the plan is approved", jobsOf("audiobooks").jobs.length === 0 && jobsOf("audiobooks").aside[0]!.why.includes("Approve the plan"));
  writeFileSync(join(shows, "decisions.jsonl"), choose + say({ section: "plan", action: "approve", print: printOf(sectionContent(show.show, new Map(), "plan")) }));
  const line = (i: number): string => `သူက လမ်းအတိုင်း ${"က".repeat(i % 9)} လျှောက်သွားပြီး တံခါးဟောင်းကို ဖွင့်လိုက်တယ်။ ${"ခ".repeat(120)}`;
  reply = (_s, _p, n) => ({ title: `${n}. တံခါး`, lines: [line(n), "*ခဏ ရပ်*", `${"ဂ".repeat(300 + n)}။`, `${"င".repeat(200)}။`] });
  (env as { TEAM_WRITES: string }).TEAM_WRITES = "";
  check("the small model is not given a book script", jobsOf("audiobooks").jobs.length === 0 && jobsOf("audiobooks").aside.some((x) => x.why.includes("Claude Code")));
  (env as { TEAM_WRITES: string }).TEAM_WRITES = "yes";
  await runTeam("audiobooks");
  const pack = listPacks("audiobooks")[0];
  check("an approved plan becomes a script with its passages", Boolean(pack && "pack" in pack && pack.id === "001-tale-1" && pack.pack.part === 1 && pack.pack.parts.length >= 2 && passagesOf("audiobooks", show.show, pack.pack)?.length === pack.pack.parts.length), readTeam("audiobooks").at(-1));
  check("the next part waits until this one is read", jobsOf("audiobooks").jobs.length === 0);

  // ── One at a time ──
  check("two teams cannot work at once", takeLock("co-define") && atWork()?.ws === "co-define" && !(await runTeam("audiobooks")));
  freeLock();
  setDaily("co-define", true);
  check("the morning switch starts tomorrow, not now", isDaily("co-define") && !dueToday("co-define"));
  writeFileSync(join(co, "team-daily"), "2020-01-01");
  check("and only once a day", dueToday("co-define") && !dueToday("co-define"));
} finally {
  server.close();
  rmSync(root, { recursive: true, force: true });
}
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
