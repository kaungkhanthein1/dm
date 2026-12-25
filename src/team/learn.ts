/**
 * The Learner: what the operator's own edits have in common. The model only says which
 * edits belong together and why. Code counts them, copies the lines exactly and decides
 * what is a rule: three edits that agree, or one spelling. The same rules as in
 * .claude/skills/platform-voice and presenter-voice, and the same files.
 */
import { join } from "node:path";
import { z } from "zod";
import { editsOf, netEdits, readEdits, readVoice, type Edit } from "../pack/edits.js";
import { OUTPUT_ROOT } from "../render/renderer.js";
import { sentences } from "./checks.js";
import type { Engine } from "./engine.js";
import { replaceFile } from "./log.js";

const lessons = z.object({
  lessons: z
    .array(
      z.object({
        name: z.string().min(1),
        rule: z.string().min(1),
        edits: z.array(z.number().int()).min(1),
        kind: z.enum(["style", "spelling", "only this line"]),
        wrong: z.string(),
        right: z.string(),
      })
    )
    .max(8),
});
type Lesson = z.infer<typeof lessons>["lessons"][number];

const flat = (s: string): string => s.replace(/\s*\n+\s*/g, " / ").trim();
const line = (s: string): string => flat(s).replace(/\*\*/g, "");

/** What an edit took out and put in, sentence by sentence. The model cannot overlook it then. */
export function changeOf(e: Pick<Edit, "before" | "after">): { out: string[]; in: string[] } {
  const a = sentences(e.before), b = sentences(e.after);
  return { out: a.filter((x) => !b.includes(x)), in: b.filter((x) => !a.includes(x)) };
}
const OUT = "Leave this out";
/** The same words taken out again and again need no model to see. */
function cuts(edits: Edit[]): { lessons: Map<string, Edit[]>; rest: Edit[] } {
  const by = new Map<string, Edit[]>();
  for (const e of edits) {
    const c = changeOf(e);
    if (!c.in.length) for (const x of c.out) by.set(x, [...(by.get(x) ?? []), e]);
  }
  const lessons = new Map([...by].filter(([, es]) => es.length >= 2));
  const seen = new Set([...lessons.values()].flat());
  return { lessons, rest: edits.filter((e) => !seen.has(e)) };
}

/** A spelling counts only when the edit really shows it. */
const isSpelling = (l: Lesson, edits: Edit[]): boolean =>
  l.kind === "spelling" && l.wrong.length > 2 && l.wrong !== l.right && !l.right.includes(l.wrong) && edits.some((e) => e.before.includes(l.wrong) && !e.after.includes(l.wrong) && e.after.includes(l.right) && l.right.length > 0);

/** The guide as text. Lessons that point at no real edit are dropped. */
export function guideOf(found: Lesson[], edits: Edit[]): { always: string[]; spelling: string[]; maybe: string[] } {
  const always: string[] = [], spelling: string[] = [], maybe: string[] = [];
  for (const l of found) {
    const mine = [...new Set(l.edits)].map((i) => edits[i - 1]).filter((e): e is Edit => Boolean(e));
    if (!mine.length || l.kind === "only this line" || /\bno (change|edit)/i.test(`${l.name} ${l.rule}`)) continue;
    if (isSpelling(l, mine)) {
      spelling.push(`- ${line(l.wrong)} → ${line(l.right)}`);
      continue;
    }
    const e = mine.at(-1)!;
    const text = `- **${line(l.name).replace(/[.:]+$/, "")}.** ${line(l.rule)} Before: ${line(e.before) || "(nothing)"} After: ${line(e.after) || "(removed)"}`;
    (mine.length >= 3 ? always : maybe).push(text);
  }
  return { always, spelling, maybe };
}

const HEADS = ["Always", "Spelling and names", "Maybe"] as const;
/** New lines go under their heading, and a guide written by hand keeps every line it has. */
function merge(old: string, add: Record<(typeof HEADS)[number], string[]>): string {
  const section = (h: string): string[] => (old.split(/^### /m).find((s) => s.startsWith(`${h}\n`)) ?? "").split("\n").slice(1).filter((l) => l.startsWith("- "));
  return HEADS.map((h) => ({ h, lines: [...new Set([...section(h), ...add[h]])] }))
    .filter((x) => x.lines.length)
    .map((x) => `### ${x.h}\n\n${x.lines.join("\n")}`)
    .join("\n\n");
}

export async function learn(engine: Engine, ws: string, platform: string, name: string): Promise<string> {
  const all = editsOf(readEdits(ws), platform);
  const voice = readVoice(ws, platform);
  const byTeam = voice?.text.includes(MARK) ?? false;
  // Its own guide is made again from every edit, so a "maybe" can become a rule. One made by hand only grows.
  const edits = netEdits(voice && !byTeam ? all.filter((e) => e.at > voice.learned) : all).slice(-30);
  const same = cuts(edits);
  const answer = same.rest.length
    ? await engine.ask(
        [
          { role: "system", content: `You study how an owner corrects drafts, so the next draft needs fewer corrections. Say what the changes do for the ${platform ? `reader of a ${name} post` : "person who reads the script aloud"}. Plain, short English. Never invent a preference that the edits do not show. When two edits disagree, the later one is right.` },
          {
            role: "user",
            content: `The owner's edits, oldest first:\n\n${same.rest
              .map((e, i) => {
                const c = changeOf(e);
                return `Edit ${i + 1}\nBefore: ${flat(e.before) || "(nothing, a line was added)"}\nAfter: ${flat(e.after) || "(the line was removed)"}\nTaken out: ${c.out.join(" / ") || "nothing, only the line breaks changed"}\nPut in: ${c.in.join(" / ") || "nothing"}`;
              })
              .join("\n\n")}\n\nGroup the edits that were made for the same reason. For each group give: name (2 to 5 words), rule (one sentence: what to do next time and why), edits (their numbers), and kind: "spelling" when a word or a name is written another way (then copy the old and the new word into wrong and right), "only this line" when it could never come up again, otherwise "style". Leave wrong and right empty unless it is a spelling.`,
          },
        ],
        lessons,
        { temperature: 0.1 }
      )
    : { lessons: [] };
  const g = guideOf(answer.lessons, same.rest);
  for (const [words, es] of same.lessons) (es.length >= 3 ? g.always : g.maybe).push(`- **${OUT}.** ${line(words)}`);
  const body = merge(byTeam ? "" : (voice?.text ?? ""), { Always: g.always, "Spelling and names": g.spelling, Maybe: g.maybe });
  const mark = voice && !byTeam ? "" : `\n\n${MARK}`;
  replaceFile(ws, join(OUTPUT_ROOT, ws, platform ? `voice-${platform}.md` : "voice.md"), `---\nlearned: "${all.at(-1)!.at}"\n---\n\n${body || "Nothing that would come up again yet."}${mark}\n`);
  const count = g.always.length + g.spelling.length;
  return `${edits.length} ${edits.length === 1 ? "edit" : "edits"} read. ${count} ${count === 1 ? "rule" : "rules"}, ${g.maybe.length} maybe.`;
}
const MARK = "Kept by the team, from your edits.";

/** The guide and the latest corrections, for whoever writes next. */
export function voiceFor(ws: string, platform: string): { text: string; fix: (s: string) => string; problems: (s: string) => string[] } {
  const voice = readVoice(ws, platform)?.text.replace(MARK, "").trim() ?? "";
  const pairs = netEdits(editsOf(readEdits(ws), platform)).filter((e) => e.before && e.after && e.before.length + e.after.length < 500).slice(-4);
  const spelled = [...voice.matchAll(/^- (.+?) → (.+)$/gm)].map((m) => [m[1]!.trim(), m[2]!.trim()] as const).filter(([a, b]) => a.length > 2 && !b.includes(a));
  // Only what stands under Always. A maybe is for the Writer to weigh.
  const banned = [...(voice.split(/^### Maybe/m)[0] ?? "").matchAll(new RegExp(`^- \\*\\*${OUT}\\.\\*\\* (.+)$`, "gm"))].map((m) => m[1]!.trim());
  return {
    text: [
      voice && `How the owner likes it. Follow every line under Always:\n${voice}`,
      pairs.length && `The owner's latest corrections. Write so that these would not be needed again, but never copy these lines:\n${pairs.map((e) => `Before: ${flat(e.before)}\nAfter: ${flat(e.after)}`).join("\n")}`,
    ].filter(Boolean).join("\n\n"),
    problems: (s) => banned.filter((x) => s.includes(x)).map((x) => `The owner always takes this out: “${x}”.`),
    // A spelling is certain, so code puts it right instead of asking for it.
    fix: (s) => spelled.reduce((t, [a, b]) => t.replaceAll(a, b), s),
  };
}
