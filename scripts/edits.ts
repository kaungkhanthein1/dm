/**
 * What the operator changed on the page, for the presenter-voice and platform-voice skills.
 * Usage: npm run edits -- <workspace> [platform] [--all]
 * With a platform: the edits to its posts. Without: the edits to book scripts, or a
 * count for each platform when the workspace has platforms.
 * Default: only edits the voice guide has not taken in yet. Reads files, writes nothing.
 */
import { editsOf, newEdits, netEdits, readEdits, readVoice } from "../src/pack/edits.js";
import { chosenId, listShows, readDecisions, scriptsOf, sectionState } from "../src/show/store.js";
import { listTenants, loadTenant } from "../src/tenants/loader.js";

const args = process.argv.slice(2);
const flag = args.includes("--all") ? "--all" : "";
const [ws = "", platform = ""] = args.filter((a) => a !== "--all");
if (!listTenants().includes(ws)) {
  console.error(`Name a workspace: ${listTenants().join(", ")}`);
  process.exit(1);
}
const platforms = loadTenant(ws).platforms.map((p) => p.id);
if (platform && !platforms.includes(platform)) {
  console.error(`Name a platform: ${platforms.join(", ") || "this workspace has none"}`);
  process.exit(1);
}
if (platforms.length && !platform) {
  for (const p of platforms) console.log(`${p}: ${newEdits(ws, p).length} not learned yet, ${netEdits(editsOf(readEdits(ws), p)).length} in all`);
  process.exit(0);
}
const every = editsOf(readEdits(ws), platform);
const edits = flag === "--all" ? netEdits(every) : newEdits(ws, platform);
const voice = readVoice(ws, platform);
console.log(`# ${edits.length} ${flag === "--all" ? "edits in all" : "edits not learned yet"}`);
console.log(voice ? `Voice guide learned up to: ${voice.learned || "nothing"}` : "No voice guide yet.");
for (const e of edits) {
  console.log(`\n## ${e.pack}, ${e.scene}\nBefore:\n${e.before || "(nothing: this line was added)"}\n\nAfter:\n${e.after || "(nothing: this line was removed)"}`);
}
const total = new Map<string, number>();
for (const e of netEdits(every)) total.set(e.pack, (total.get(e.pack) ?? 0) + 1);
if (total.size) console.log(`\nEdits per ${platform ? "post" : "script"}: ${[...total].map(([pack, n]) => `${pack} ${n}`).join(", ")}`);
const decisions = platform ? [] : readDecisions(ws);
const book = platform ? undefined : listShows(ws).find((s) => s.id === chosenId(decisions));
if (book && "show" in book) {
  const state = sectionState(book.show, scriptsOf(ws, book.id), decisions, "plan").is;
  console.log(`\nThe plan of ${book.id}: ${{ approved: "approved as it stands", asked: "the presenter asked for a change", yours: "waiting for approval", none: "not made" }[state]}`);
}
if (edits.length && flag !== "--all") console.log(`\nAfter updating the guide, set learned: "${every.at(-1)!.at}"`);
