/**
 * The Writer and the Planner for a company: posts for each platform, a rewrite after the
 * operator's note, and the next idea. The model writes words into a fixed form. Code
 * chooses the facts, writes the files and refuses what it can prove wrong.
 */
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseDocument, stringify } from "yaml";
import { z } from "zod";
import { OUTPUT_ROOT } from "../render/renderer.js";
import { drawPost, isPicture, parsePost, type Post } from "../story/posts.js";
import type { Scene } from "../story/picture.js";
import { answerTo, listStories, pieceState, planOf, type LogEntry, type Story } from "../story/store.js";
import { loadTenant } from "../tenants/loader.js";
import type { Platform } from "../tenants/schemas.js";
import { alike, burmese, postProblems, sentences } from "./checks.js";
import type { Engine, Message } from "./engine.js";
import { voiceFor } from "./learn.js";
import { replaceFile } from "./log.js";

/** The checks refused every draft. Nothing was saved. */
export class Stopped extends Error {
  constructor(public problems: string[], public drafts: number) {
    super(problems.join(" "));
  }
}
export interface Made {
  said: string;
  drafts: number;
}
const TRIES = 3; // the first draft and two send-backs (docs/BOOK_TEAM.md)

/** Draft, check, send back at most twice. */
export async function drafts<T extends z.ZodTypeAny>(engine: Engine, messages: Message[], shape: T, check: (d: z.output<T>) => string[], tidy: (d: z.output<T>) => z.output<T> = (d) => d): Promise<{ draft: z.output<T>; drafts: number }> {
  let problems: string[] = [];
  let talk = messages;
  for (let i = 1; i <= TRIES; i++) {
    // A little warmer each time: the same words would fail the same way.
    const draft = tidy(await engine.ask(talk, shape, { temperature: 0.3 + i * 0.15 }));
    problems = check(draft);
    if (!problems.length) return { draft, drafts: i };
    talk = [...messages, { role: "assistant", content: JSON.stringify(draft) }, { role: "user", content: `The Checker sends this back:\n${problems.map((p) => `- ${p}`).join("\n")}\nWrite it again, complete, with these put right.` }];
  }
  throw new Stopped(problems, TRIES);
}

const all = (ws: string): Story[] => listStories(ws).flatMap((e) => ("story" in e ? [e.story] : []));
const projectOf = (ws: string, s: Story): Story => (s.of ? all(ws).find((x) => x.id === s.of)! : s);

/** What may be said: the facts on file and the operator's own answers. */
export function factsOf(ws: string, s: Story, log: LogEntry[]): string[] {
  const p = projectOf(ws, s);
  const answers = p.questions.flatMap((q) => {
    const a = q.permission ? undefined : answerTo(log, p.id, q.id);
    return a ? [`${q.ask} ${a.note.replace(/\s*\n\s*/g, " ")}`] : [];
  });
  // An idea may lean on what the project does, or a post about one fact would have nothing to stand on.
  return [...new Set([...s.can, ...(s.of ? p.can : answers)])];
}

// ── One post ─────────────────────────────────────────────────────────────
const words = z.object({ headline: z.array(z.string().min(1).max(60)).min(1).max(3), strong: z.number().int(), support: z.string().max(120) });
const glass = z.object({ kind: z.enum(["flow", "list"]), title: z.string().min(1).max(60), lines: z.array(z.object({ icon: z.enum(["file", "rules", "check", "memory", "phone", "person", "lock", "chat"]), text: z.string().min(1).max(60) })).min(2).max(3), result: z.string().min(1).max(60) });
type Words = z.infer<typeof words>;

/** The form of a post, taken from one that exists: the same parts, as many pictures, glass on the same ones. */
function formOf(sample: Post, keepGlass: boolean) {
  const texts = sample.parts.filter((p) => !isPicture(p.title)).map((p) => p.title);
  const scenes = keepGlass ? [] : sample.pictures.flatMap((p, i) => (p.scene ? [i] : []));
  const shape = z.object({
    text: z.object(Object.fromEntries(texts.map((t) => [t, z.string().min(1)]))),
    pictures: z.array(words).min(sample.pictures.length).max(sample.pictures.length),
    ...(scenes.length ? { glass } : {}),
  });
  return { shape, scenes };
}
interface Draft {
  text: Record<string, string>;
  pictures: Words[];
  glass?: z.infer<typeof glass>;
}
function draftOf(p: Post): Draft {
  const drawn = p.parts.filter((x) => isPicture(x.title));
  return {
    text: Object.fromEntries(p.parts.filter((x) => !isPicture(x.title)).map((x) => [x.title, x.text])),
    pictures: drawn.map((x) => {
      const [head = "", ...rest] = x.text.split(/\n{2,}/);
      const lines = head.split("\n");
      return { headline: lines.map((l) => l.replace(/\*\*/g, "")), strong: Math.max(0, lines.findIndex((l) => l.includes("**"))) + 1, support: rest.join(" ") };
    }),
  };
}
const wordsText = (w: Words): string => `${w.headline.map((l, i) => (i + 1 === w.strong ? `**${l}**` : l)).join("\n")}${w.support.trim() ? `\n\n${w.support.trim()}` : ""}`;
const sceneOf = (g: NonNullable<Draft["glass"]>): Scene =>
  g.kind === "list" ? { kind: "list", icon: g.lines[0]!.icon, title: g.title, rows: g.lines } : { kind: "flow", from: g.lines, to: { icon: "check", text: g.result } };
const textOf = (d: Draft): string => [...Object.values(d.text), ...d.pictures.flatMap((p) => [...p.headline, p.support]), ...(d.glass ? [d.glass.title, d.glass.result, ...d.glass.lines.map((l) => l.text)] : [])].join("\n");

function fileOf(d: Draft, sample: Post, keepGlass: boolean): string {
  let n = 0;
  const pictures = sample.pictures.map((old, i) => {
    const w = d.pictures[i]!;
    const scene = keepGlass ? old.scene : old.scene && d.glass ? sceneOf(d.glass) : undefined;
    return { alt: `${w.headline.join(" ")}${scene?.kind === "flow" ? `: ${scene.from.map((x) => x.text).join(", ")}, then ${scene.to.text}` : ""}`, ...(scene ? { scene } : {}) };
  });
  const head = { pictures, ...(keepGlass && sample.small ? { small: sample.small } : {}), ...(sample.ask.length ? { ask: sample.ask } : {}) };
  // "---" and "###" divide the file, so a line of the text may not start with them.
  const safe = (s: string): string => s.trim().replace(/^(---+|#{2,} )/gm, "");
  const body = sample.parts.map((p) => `### ${p.title}\n\n${isPicture(p.title) ? wordsText(d.pictures[n++]!) : safe(d.text[p.title]!)}`).join("\n\n");
  return `---\n${stringify(head, { lineWidth: 0 })}---\n\n${body}\n`;
}

const RULES = `Say only what the facts prove. No numbers, savings, users or client names that are not in them.
Write for one person who has this problem today. Short sentences. No slogans.
Write it new for this platform. Never translate or shorten a post from another one, and never reuse the example's sentences.
Burmese is spoken, warm Burmese, and never tells whether the speaker is a man or a woman.
A picture holds one thought: a headline of two or three very short lines. "strong" is the number of the line that matters most. "support" is one short line under it.
A picture shows the calm result. Never an error, a warning or a failure.`;

export async function writePost(engine: Engine, ws: string, s: Story, p: Platform, log: LogEntry[], ask: { note: string; keep: boolean } | null): Promise<Made> {
  const now = s.posts[p.id];
  const stories = all(ws);
  // The form comes from the post being changed, else from the newest post the operator approved, else any.
  const others = stories.filter((x) => x.id !== s.id && x.posts[p.id]);
  const approved = log.filter((e) => e.action === "approve" && e.on === p.id).map((e) => e.story);
  const sample = now ?? (others.find((x) => x.id === approved.at(-1)) ?? others[0])?.posts[p.id];
  if (!sample) throw new Stopped([`There is no ${p.name} post yet to take the form from. Write the first one with Claude Code.`], 0);
  const keepGlass = Boolean(ask && now);
  const { shape } = formOf(sample, keepGlass);
  const project = projectOf(ws, s);
  const facts = factsOf(ws, s, log);
  const cannot = [...new Set([...project.cannot, ...s.cannot])];
  const voice = voiceFor(ws, p.id);
  const t = loadTenant(ws);
  const example = JSON.stringify(draftOf(sample));
  const my = burmese(example) > 0.3;
  // What the operator approved for the same idea elsewhere is the surest ground. An unread draft is not.
  const read = ask ? undefined : Object.entries(s.posts).find(([on]) => on !== p.id && pieceState(s, log, on).is === "approved");
  const same = read ? `\nThe owner approved this post about the same idea, for another place. Say the same things in your own form, never more:\n${textOf(draftOf(read[1]!))}\n` : "";
  const messages: Message[] = [
    { role: "system", content: `You write ${p.name} posts for ${t.brand.name}. ${p.feel}. Write in ${my ? "Burmese" : "English"}.\n\nRules for ${p.name}:\n${p.rules.map((r) => `- ${r}`).join("\n")}\n\nAlways:\n${RULES}${voice.text ? `\n\n${voice.text}` : ""}` },
    {
      role: "user",
      content: `The project: ${project.title}. ${project.line}\nThe one idea of this post: ${s.title}. ${s.line}\n${s.who}\n\nFacts you may use:\n${facts.map((f) => `- ${f}`).join("\n")}\n${cannot.length ? `\nNever say or hint:\n${cannot.map((f) => `- ${f}`).join("\n")}\n` : ""}${same}\n${
        ask && now ? `The post now:\n${example}\n\nThe owner asks: ${ask.note}\n\nWrite the whole post again with that done. Keep every line the owner did not ask about as it is.` : `An example of the form and the length, about something else:\n${example}\n\nWrite the post about this idea in the same form.${"glass" in shape.shape ? ' "glass" is what the picture shows: two or three short things that go in, and the calm result. An idea of the product, in very few words.' : ""}`
      }`,
    },
  ];
  const known = `${t.brand.name} ${stories.flatMap((x) => [x.title, x.line, ...Object.values(x.posts).flatMap((q) => q.parts.map((y) => y.text))]).join(" ")}`;
  const { draft, drafts: tries } = await drafts(
    engine,
    messages,
    shape,
    (raw) => {
      const d = raw as Draft;
      const text = textOf(d);
      const problems = postProblems(text, { proof: [...facts, s.title, s.line, project.title, project.line, ...(ask ? [ask.note, now ? textOf(draftOf(now)) : ""] : [])].join("\n"), known, sample: textOf(draftOf(sample)), others: ask ? [] : others.map((x) => textOf(draftOf(x.posts[p.id]!))) });
      problems.push(...voice.problems(text));
      // A full caption cannot make up for a thin post.
      const model = draftOf(sample).text;
      const thin = ask ? undefined : Object.entries(d.text).find(([k, v]) => v.length < model[k]!.length * 0.55);
      if (thin) problems.push(`“${thin[0]}” is too short. Say what the reader's day looks like, what the system does, and how it shows that, in about ${sentences(model[thin[0]]!).length} sentences.`);
      if (d.pictures.some((w) => w.headline.some((l) => /[*#]/.test(l)))) problems.push("A headline has marks like * or # in it.");
      // The one wish code can measure.
      if (ask && now && /\bshort|တို/i.test(ask.note) && Object.entries(d.text).some(([k, v]) => v.replace(/#\S+/g, "").trim().length > draftOf(now).text[k]!.replace(/#\S+/g, "").trim().length * 0.8)) problems.push("The owner asked for it shorter. Leave out whole sentences: a quarter of the text or more.");
      if (ask && now && JSON.stringify(d) === JSON.stringify(draftOf(now))) problems.push("Nothing was changed.");
      return problems;
    },
    (raw) => {
      const d = JSON.parse(voice.fix(JSON.stringify(raw))) as Draft;
      for (const w of d.pictures) w.strong = Math.min(Math.max(1, w.strong), w.headline.length);
      // One tick after another says nothing.
      const lines = d.glass?.lines ?? [];
      if (new Set(lines.map((l) => l.icon)).size === 1) lines.forEach((l, i) => (l.icon = (["file", "rules", "memory"] as const)[i % 3]!));
      return d as typeof raw;
    }
  );
  return save(ws, s, p, fileOf(draft as Draft, sample, keepGlass), tries);
}

// ── A page of text (website, offer) ──────────────────────────────────────
async function save(ws: string, s: Story, p: Platform, file: string, tries: number): Promise<Made> {
  parsePost(file); // what cannot be read is never saved
  const dir = join(OUTPUT_ROOT, ws, "stories", s.id, "posts");
  mkdirSync(dir, { recursive: true });
  replaceFile(ws, join(dir, `${p.id}.md`), file);
  try {
    await drawPost(ws, s.id, p.id);
  } catch (err) {
    return { said: `Written. The picture could not be drawn: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}. Draw it on the page.`, drafts: tries };
  }
  return { said: "Ready for you to read.", drafts: tries };
}

/** Notes that ask for less, never for something new. */
export const ONLY_CUTS = /\b(short|shorter|shorten|remove|delete|cut|hashtags?|(?:take|leave) (?:\S+ ){0,3}(?:out|away|off))\b|တို|ဖြုတ်|ဖျက်/i;

/** The model points at sentences to leave out. It writes nothing, so it cannot say anything the operator did not read before. */
export async function cutPost(engine: Engine, ws: string, s: Story, p: Platform, note: string): Promise<Made> {
  const now = s.posts[p.id]!;
  const d = draftOf(now);
  const tags = /#[^\s#]+/g;
  // Each piece keeps the space after it, so what stays is exactly as it was.
  const pieces = Object.entries(d.text).flatMap(([part, text]) => (text.match(/[^.!?။\n]*(?:[.!?။]+|\n+|$)[ \n]*/g) ?? []).filter(Boolean).map((words) => ({ part, words })));
  const real = pieces.map((x, i) => ({ ...x, i })).filter((x) => x.words.replace(tags, "").trim());
  const noTags = /hashtag/i.test(note);
  const shorter = /\bshort|တို/i.test(note);
  const more = !noTags || shorter || note.trim().split(/[.။]\s*/).filter(Boolean).length > 1;
  let drop: number[] = [];
  let tries = 0;
  const size = (xs: typeof real): number => xs.reduce((n, x) => n + x.words.length, 0);
  if (more) {
    const r = await drafts(
      engine,
      [
        { role: "system", content: "You shorten a post for its owner by leaving out whole sentences. You never write or change a word. What stays must still read well and mean the same: never leave out the first sentence, the question at the end, or a sentence the next one needs." },
        { role: "user", content: `The post, one numbered sentence a line:\n${real.map((x, n) => `${n + 1}. ${x.words.trim()}`).join("\n")}\n\nThe owner asks: ${note}\n\nGive "leaveOut": the numbers to leave out${shorter ? ", about a third of the post" : ""}.` },
      ],
      z.object({ leaveOut: z.array(z.number().int()) }),
      ({ leaveOut }) => {
        const stays = real.filter((_, n) => !leaveOut.includes(n + 1));
        const share = size(stays) / size(real);
        if (leaveOut.some((n) => n < 1 || n > real.length)) return [`Use only the numbers 1 to ${real.length}.`];
        if (leaveOut.includes(1)) return ["Keep sentence 1."];
        if (share < 0.45) return ["That leaves too little. Leave out fewer."];
        if (shorter && share > 0.85) return ["That is not shorter. Leave out more."];
        return leaveOut.length || noTags ? [] : ["Name at least one sentence."];
      }
    );
    drop = r.draft.leaveOut.map((n) => real[n - 1]!.i);
    tries = r.drafts;
  }
  const text = Object.fromEntries(
    Object.keys(d.text).map((part) => {
      let left = "";
      pieces.forEach((x, i) => {
        if (x.part !== part) return;
        if (!drop.includes(i)) left += x.words;
        // The last sentence of a paragraph leaves its break behind.
        else if (/\n\s*$/.test(x.words) && left && !/\n\s*$/.test(left)) left = `${left.trimEnd()}\n\n`;
      });
      return [part, (noTags ? left.replace(tags, "") : left).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim()];
    })
  );
  const file = fileOf({ ...d, text }, now, true);
  if (Object.values(text).some((x) => !x)) throw new Stopped(["Nothing would be left of one part."], tries);
  return save(ws, s, p, file, Math.max(1, tries));
}

export async function writePiece(engine: Engine, ws: string, s: Story, id: "website" | "offer" | "demo", log: LogEntry[], note: string): Promise<Made> {
  const now = s[id];
  const sample = now ?? all(ws).find((x) => x.id !== s.id && x[id])?.[id];
  if (!sample) throw new Stopped(["There is no page like this yet to take the form from. Write the first one with Claude Code."], 0);
  const facts = factsOf(ws, s, log);
  const t = loadTenant(ws);
  const my = burmese(sample.text) > 0.3;
  const { draft, drafts: tries } = await drafts(
    engine,
    [
      { role: "system", content: `You write for ${t.brand.name}. Write in ${my ? "Burmese" : "English"}, as plain text with "## " before a heading and "- " before a list line.\n\n${RULES.split("\n").slice(0, 4).join("\n")}` },
      { role: "user", content: `The project: ${s.title}. ${s.line} ${s.who}\n\nFacts you may use:\n${facts.map((f) => `- ${f}`).join("\n")}\n\nNever say or hint:\n${s.cannot.map((f) => `- ${f}`).join("\n")}\n\n${now ? `The text now:\n${now.text}\n\nThe owner asks: ${note}\n\nWrite the whole text again with that done. Keep the rest as it is.` : `An example of the form, about another project:\n${sample.text}\n\nWrite this text for the project above.`}` },
    ],
    z.object({ text: z.string().min(1) }),
    (d) => {
      const problems = postProblems(d.text, { proof: [...facts, s.title, s.line, note, now?.text ?? ""].join("\n"), known: `${t.brand.name} ${sample.text}`, sample: sample.text, others: now ? [] : [sample.text] });
      if (d.text.trim() === now?.text.trim()) problems.push("Nothing was changed.");
      return problems;
    }
  );
  const path = join(OUTPUT_ROOT, ws, "stories", s.id, "story.yaml");
  const doc = parseDocument(readFileSync(path, "utf8"));
  if (now) doc.setIn([id, "text"], `${draft.text.trim()}\n`);
  else doc.set(id, { text: `${draft.text.trim()}\n` });
  replaceFile(ws, path, doc.toString({ lineWidth: 0 }));
  return { said: "Ready for you to read.", drafts: tries };
}

/** The answers are in the posts now, so they no longer wait. */
export function markUsed(ws: string, id: string, at: string): void {
  const path = join(OUTPUT_ROOT, ws, "stories", id, "story.yaml");
  const doc = parseDocument(readFileSync(path, "utf8"));
  doc.set("used", at);
  replaceFile(ws, path, doc.toString({ lineWidth: 0 }));
}

// ── The next idea ────────────────────────────────────────────────────────
/** The next Tuesday or Thursday after the last day in the plan. */
export function nextDay(days: string[], now = new Date()): string {
  const d = new Date(`${[now.toISOString().slice(0, 10), ...days.filter(Boolean)].sort().at(-1)!}T00:00:00Z`);
  do d.setUTCDate(d.getUTCDate() + 1);
  while (![2, 4].includes(d.getUTCDay()));
  return d.toISOString().slice(0, 10);
}
const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");

/** Facts no set of posts stands on yet, the operator's answers first. Without one there is nothing new to say. */
export function freshFacts(ws: string, project: Story, log: LogEntry[]): string[] {
  const used = new Set(all(ws).filter((s) => s.of === project.id).flatMap((s) => s.can));
  const facts = factsOf(ws, project, log).filter((f) => !used.has(f));
  return [...facts.filter((f) => !project.can.includes(f)), ...facts.filter((f) => project.can.includes(f))];
}

export async function planIdea(engine: Engine, ws: string, project: Story, log: LogEntry[]): Promise<Made & { id: string }> {
  const ideas = all(ws).filter((s) => s.of === project.id);
  const fact = freshFacts(ws, project, log)[0];
  if (!fact) throw new Stopped(["Every fact about this project already has its posts. Answer a question on it, and there is something new to say."], 0);
  const shape = z.object({ title: z.string().min(1).max(70), line: z.string().min(1).max(160), who: z.string().min(1).max(160), why: z.string().min(1).max(200) });
  const examples = (ideas.length ? ideas : [project]).slice(-3);
  const { draft, drafts: tries } = await drafts(
    engine,
    [
      { role: "system", content: "You plan posts for a small software company that wants the next client to get in touch. A post says one thing that the owner of a local company knows from their own day. Plain, short English. Be exact: a title that would fit any software is wrong." },
      { role: "user", content: `The project: ${project.title}. ${project.line}\n\nThe one fact this post stands on:\n${fact}\n\nPosts planned before, for the tone. Yours must be about something else:\n${examples.map((s) => JSON.stringify({ title: s.title, line: s.line, who: s.who, why: s.why || "It shows the whole job first." })).join("\n")}\n${ideas.filter((s) => planOf(s, log).aside).map((s) => `The owner did not want: ${s.title}`).join("\n")}\n\nNever say or hint:\n${project.cannot.map((c) => `- ${c}`).join("\n")}\n\nGive: title (3 to 8 words, a moment or a question from the owner's day), line (one sentence that says the fact simply), who (starts with "For", names the people and their work), why (one sentence: what makes the reader stop).` },
    ],
    shape,
    (d) => {
      const problems = postProblems(`${d.title}. ${d.line} ${d.who} ${d.why}`, { proof: `${fact}\n${project.title} ${project.line} ${project.who}`, known: ideas.map((s) => `${s.title} ${s.line} ${s.who}`).join(" "), sample: `${project.title}. ${project.line}`, sized: false, others: [] });
      if (d.title.trim().split(/\s+/).length < 3 || !slug(d.title)) problems.push("The title is too general. Name the moment in the owner's day.");
      if (d.who.trim().split(/\s+/).length < 5) problems.push("“who” is too general. Name the people and their work.");
      const twin = [project, ...ideas].find((s) => alike(d.title, s.title) > 0.5 || alike(d.line, s.line) > 0.6);
      if (twin) problems.push(`This is too close to “${twin.title}”.`);
      const lent = ideas.find((s) => alike(d.who, s.who) > 0.7 || alike(d.why, s.why) > 0.6);
      if (lent) problems.push(`“who” or “why” is taken from “${lent.title}”. Write them for this idea, about its one fact.`);
      return problems;
    },
    // A title in capitals would read as a row of names. Real names keep theirs.
    (d) => ({ ...d, title: d.title.split(" ").map((w, i) => (i && /^[A-Z][a-z]+\W*$/.test(w) && !`${fact} ${project.title} ${project.line}`.includes(w) ? w.toLowerCase() : w)).join(" ") })
  );
  let id = slug(draft.title);
  for (let i = 2; existsSync(join(OUTPUT_ROOT, ws, "stories", id)); i++) id = `${slug(draft.title)}-${i}`;
  const everywhere = loadTenant(ws).platforms.map((p) => p.id);
  const day = nextDay(all(ws).map((s) => planOf(s, log).day));
  const story = { title: draft.title, line: draft.line, who: draft.who, of: project.id, for: ideas.at(-1)?.for ?? everywhere, rank: Math.max(project.rank, ...ideas.map((s) => s.rank)) + 1, day, why: draft.why, can: [fact] };
  mkdirSync(join(OUTPUT_ROOT, ws, "stories", id), { recursive: true });
  replaceFile(ws, join(OUTPUT_ROOT, ws, "stories", id, "story.yaml"), stringify(story, { lineWidth: 0 }));
  return { said: `“${draft.title}”, for ${day}.`, drafts: tries, id };
}
