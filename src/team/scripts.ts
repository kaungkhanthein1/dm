/**
 * The Writer for a channel: the next part of the chosen book. Code cuts the chapters into
 * scenes, so no passage can be left out, and each scene is written from the original
 * itself. Nothing is written before the operator approved the plan.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stringify } from "yaml";
import { z } from "zod";
import { findQuote } from "../pack/quote.js";
import { listPacks, packPath, parsePack, type Pack } from "../pack/store.js";
import { OUTPUT_ROOT } from "../render/renderer.js";
import { originalOf, passagesOf, scriptsOf, type Show } from "../show/store.js";
import { sceneProblems } from "./checks.js";
import type { Engine, Message } from "./engine.js";
import { voiceFor } from "./learn.js";
import { replaceFile } from "./log.js";
import { drafts, Stopped, type Made } from "./posts.js";

export interface Cut {
  chapter: number;
  text: string;
  from: string;
  to: string;
}
const SCENE_WORDS = 480; // the scenes made by hand hold 340 to 890
const count = (s: string): number => s.split(/\s+/).filter(Boolean).length;

/** The chapters in scenes, whole paragraphs each, with the words that find them again. */
export function cutChapters(chapters: Array<{ n: number; text: string }>): Cut[] {
  return chapters.flatMap(({ n, text }) => {
    const scenes = Math.max(1, Math.round(count(text) / SCENE_WORDS));
    const goal = count(text) / scenes;
    const groups: string[][] = [[]];
    // A paragraph longer than a scene is cut between sentences.
    const paras = text.split(/\n{2,}/).filter((p) => p.trim()).flatMap((p) => (count(p) > goal * 1.3 ? p.split(/(?<=[.!?]["”’']?)\s+(?=["“‘A-Z])/) : [p]));
    for (const p of paras) {
      const last = groups.at(-1)!;
      if (last.length && groups.length < scenes && count(last.join(" ")) + count(p) / 2 > goal) groups.push([p]);
      else last.push(p);
    }
    let after = 0;
    return groups.map((g): Cut => {
      const body = g.join("\n\n");
      const w = body.split(/\s+/).filter(Boolean);
      // As many words as it takes for the first place found to be this one.
      const start = text.indexOf(g[0]!, after);
      after = start + g[0]!.length;
      let k = 6;
      while (k < 30 && Math.abs((findQuote(text, w.slice(0, k).join(" "))?.[0] ?? -99) - start) > 3) k += 2;
      let j = 6;
      const inside = text.slice(start);
      while (j < 30 && (findQuote(inside, w.slice(-j).join(" "))?.[1] ?? 0) < body.length * 0.97) j += 2;
      return { chapter: n, text: body, from: w.slice(0, k).join(" "), to: w.slice(-j).join(" ") };
    });
  });
}

const MY_DIGITS = "၀၁၂၃၄၅၆၇၈၉";
const my = (n: number): string => String(n).replace(/\d/g, (d) => MY_DIGITS[Number(d)]!);
const sceneShape = z.object({ title: z.string().min(1).max(60), lines: z.array(z.string().min(1)).min(3).max(40) });
/** Marks that mean something in the file, and the number that code adds itself. */
const clean = (s: string): string => s.replace(/^\s*(#+|---+)\s*/gm, "").trim();

const RULES = `Retell it the way a good storyteller speaks to one listener at night. Not a translation and not a summary.
Keep every event and every important thing people say, in the same order. Leave out long descriptions that change nothing.
Short spoken sentences. Each item of "lines" is one breath: one to three sentences. Speech stands in "quotes".
Now and then a line that is only *ခဏ ရပ်* where the reader should stop for a moment, at most twice.
Add nothing that does not happen in the passage. Burmese letters only, names too.
"title" is one to four Burmese words, and gives nothing away.`;

export async function writePart(engine: Engine, ws: string, show: Show, n: number, tell: (what: string) => void): Promise<Made> {
  const part = show.plan!.parts[n - 1]!;
  const book = originalOf(ws, show);
  if (!book) throw new Stopped(["The original book is not on file, so there is nothing to write from."], 0);
  const chapters = part.chapters.map((c) => book[c - 1]);
  if (!chapters.length || chapters.some((c) => !c)) throw new Stopped([`The plan names chapters for part ${n} that the book does not have.`], 0);
  const cuts = cutChapters(chapters as Array<{ n: number; text: string }>);
  const packs = listPacks(ws).flatMap((e) => ("pack" in e ? [e.pack] : []));
  const before = scriptsOf(ws, show.id).get(n - 1);
  const model = before ?? packs[0];
  const voice = voiceFor(ws, "");
  const names = (show.book?.people ?? []).filter((p) => p.my).map((p) => `${p.name} = ${p.my} (${p.who})`).join("\n");
  const sample = model?.parts.map((x) => x).sort((a, b) => Math.abs(a.text.length - 800) - Math.abs(b.text.length - 800))[0];

  // Finished scenes are kept, so a stop in the ninth does not lose the first eight.
  const keep = join(OUTPUT_ROOT, ws, "team-scenes.json");
  const store: Record<string, { title: string; text: string }> = existsSync(keep) ? (JSON.parse(readFileSync(keep, "utf8")) as Record<string, { title: string; text: string }>) : {};
  const scenes: Array<{ title: string; text: string }> = [];
  let tries = 0;
  for (const [i, cut] of cuts.entries()) {
    const first = i === 0, last = i === cuts.length - 1;
    const messages: Message[] = [
      { role: "system", content: `You write the Burmese script of an audiobook, scene by scene, for one person to read aloud.\n\n${RULES}\n\nWrite these names exactly so:\n${names}${show.plan!.rule ? `\n\nNever: ${show.plan!.rule}` : ""}${voice.text ? `\n\n${voice.text}` : ""}` },
      {
        role: "user",
        content: `${sample ? `A scene from the last script, for the way it sounds. Never reuse its lines:\n${sample.text}\n\n` : ""}${scenes.length ? `How the scene before this one ended:\n${scenes.at(-1)!.text.split(/\n{2,}/).slice(-2).join("\n")}\n\n` : ""}The passage from ${show.title} by ${show.author}:\n${cut.text.replace(/\s*\n\s*(?!\n)/g, " ")}\n\n${first ? `This scene opens part ${n}. It opens like this: ${part.opens}\n` : ""}${last ? `This scene ends part ${n}. It stops here, and says nothing after it: ${part.stops}\n` : ""}Write this scene.`,
      },
    ];
    const key = createHash("sha256").update(JSON.stringify([show.id, n, cut.text, voice.text])).digest("hex").slice(0, 16);
    let scene = store[key];
    if (!scene) {
      tell(`Part ${n}, scene ${i + 1} of ${cuts.length}`);
      try {
        const r = await drafts(
          engine,
          messages,
          sceneShape,
          (d) => [...sceneProblems(d.title, d.lines.join("\n\n"), cut.text), ...voice.problems(d.lines.join("\n"))],
          (d) => ({ title: voice.fix(clean(d.title)).replace(/^[၀-၉\d]+\s*[။.)]\s*/, ""), lines: d.lines.map((l) => voice.fix(clean(l))).filter(Boolean) })
        );
        scene = { title: r.draft.title, text: r.draft.lines.join("\n\n") };
        tries += r.drafts;
      } catch (err) {
        if (err instanceof Stopped) throw new Stopped([`Scene ${i + 1} of ${cuts.length}: ${err.message} The scenes before it are kept.`], err.drafts);
        throw err;
      }
      store[key] = scene;
      mkdirSync(join(OUTPUT_ROOT, ws), { recursive: true });
      writeFileSync(keep, JSON.stringify(store));
    }
    scenes.push(scene);
  }

  const next = Math.max(0, ...listPacks(ws).map((e) => Number.parseInt(e.id, 10) || 0)) + 1;
  const id = `${String(next).padStart(3, "0")}-${show.id}-${n}`;
  const head = {
    title: `${show.titleMy || show.title}၊ အပိုင်း ${my(n)}၊ ${part.titleMy || part.title}`,
    line: model?.line ?? "books",
    show: show.id,
    part: n,
    original: cuts.map((c) => [{ chapter: c.chapter, from: c.from, to: c.to }]),
    note: "First draft by the team's small model. It can misread the book: compare each scene with the original beside it before you approve.",
  };
  const raw = `---\n${stringify(head, { lineWidth: 0 })}---\n\n${scenes.map((s, i) => `### ${my(i + 1)}။ ${s.title}\n\n${s.text}`).join("\n\n")}\n\n---\n\n## What the script rests on\n\nChapters ${part.chapters.join(", ")} of the original, cut into ${cuts.length} scenes. No passage was left out of what the Writer was given.\n\n## Checked by code\n\nBurmese letters only, no line said twice, and a length that fits each passage. Whether every scene is told truthfully was not checked. Only you can say that.\n`;
  const pack = parsePack(id, raw);
  passagesOf(ws, show, pack); // throws when a passage cannot be found again
  mkdirSync(join(OUTPUT_ROOT, ws, "packs"), { recursive: true });
  replaceFile(ws, packPath(ws, id), raw);
  writeFileSync(keep, "{}");
  return { said: `${cuts.length} scenes, ready for you to read.`, drafts: tries };
}

/** The operator's note on a script: only the scenes it is about are written again. */
export async function changeScript(engine: Engine, ws: string, show: Show, pack: Pack, note: string): Promise<Made> {
  const { scenes } = await engine.ask(
    [{ role: "user", content: `The scenes of a script:\n${pack.parts.map((p, i) => `${i + 1}. ${p.title}: ${p.text.replace(/\s+/g, " ").slice(0, 160)}`).join("\n")}\n\nThe owner's note: ${note}\n\nWhich scenes must change? Give their numbers, as few as possible.` }],
    z.object({ scenes: z.array(z.number().int()).min(1).max(pack.parts.length) }),
    { temperature: 0.1 }
  );
  const chosen = [...new Set(scenes)].filter((i) => pack.parts[i - 1]).sort((a, b) => a - b);
  if (!chosen.length) throw new Stopped(["It is not clear which scene the note is about. Name the scene in your note."], 1);
  const passages = passagesOf(ws, show, pack);
  const voice = voiceFor(ws, "");
  let tries = 0;
  let raw = readFileSync(packPath(ws, pack.id), "utf8").replace(/\r\n/g, "\n");
  for (const i of chosen) {
    const old = pack.parts[i - 1]!;
    const passage = passages?.[i - 1]?.map((p) => p.text).join("\n\n");
    const r = await drafts(
      engine,
      [
        { role: "system", content: `You correct the Burmese script of an audiobook.\n\n${RULES}${voice.text ? `\n\n${voice.text}` : ""}` },
        { role: "user", content: `${passage ? `The passage it retells:\n${passage}\n\n` : ""}The scene now:\n${JSON.stringify({ title: old.title, lines: old.text.split(/\n{2,}/) })}\n\nThe owner asks: ${note}\n\nWrite this scene again with that done. Keep every line the owner did not ask about as it is.` },
      ],
      sceneShape,
      (d) => [...sceneProblems(d.title, d.lines.join("\n\n"), passage ?? old.text), ...(d.lines.join("\n\n") === old.text && d.title === old.title ? ["Nothing was changed."] : [])],
      (d) => ({ title: voice.fix(clean(d.title)), lines: d.lines.map((l) => voice.fix(clean(l))).filter(Boolean) })
    );
    tries += r.drafts;
    const was = raw.split(/^### /m)[i]!;
    const tail = was.search(/\n---\n/); // the last scene is followed by the notes
    const parts = raw.split(/^### /m);
    parts[i] = `${r.draft.title}\n\n${r.draft.lines.join("\n\n")}\n${tail < 0 ? "\n" : was.slice(tail)}`;
    raw = parts.join("### ");
  }
  parsePack(pack.id, raw);
  replaceFile(ws, packPath(ws, pack.id), raw);
  return { said: `Scene ${chosen.join(", ")} written again. Read it once more.`, drafts: tries };
}
