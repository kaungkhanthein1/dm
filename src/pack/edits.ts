/**
 * The presenter's own edits to a script, made on the page while reading.
 * Each one changes the Pack file and is recorded in OUTPUT_ROOT/<ws>/edits.jsonl.
 * The record is what the presenter-voice skill learns from; what it learned is
 * OUTPUT_ROOT/<ws>/voice.md. No AI here: saving only writes these two files.
 */
import { appendFileSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { OUTPUT_ROOT } from "../render/renderer.js";
import { blocksOf, packPath, parsePack } from "./store.js";

/** The block of a scene that is its title. */
export const TITLE = -1;

/** A reason the presenter can act on. Nothing was saved. */
export class EditRefused extends Error {}

const editSchema = z.object({
  at: z.string(),
  pack: z.string(),
  scene: z.string(),
  /** Empty = a line was added. */
  before: z.string(),
  /** Empty = the line was removed. */
  after: z.string(),
});
export type Edit = z.infer<typeof editSchema>;

const logOf = (ws: string): string => join(OUTPUT_ROOT, ws, "edits.jsonl");
/** A platform's posts have their own guide: what suits one platform is wrong on another. */
const voicePath = (ws: string, platform: string): string => join(OUTPUT_ROOT, ws, platform ? `voice-${platform}.md` : "voice.md");
const clean = (s: string): string => blocksOf(s.replace(/\r\n?/g, "\n")).join("\n\n");

/** The file with one line, or the scene's title, changed. Everything else stays as it was. */
export function editText(raw: string, at: { scene: number; block: number; before: string; after: string }): { raw: string; scene: string } {
  const file = raw.replace(/\r\n/g, "\n");
  const m = file.match(/^(---\n[\s\S]*?\n---\n)([\s\S]*)$/);
  const before = clean(at.before);
  const after = clean(at.after);
  if (!m) throw new EditRefused("The script file has lost its first lines.");
  if (/^---\s*$/m.test(after) || /^### /m.test(after)) throw new EditRefused("A line cannot be --- or start with ###. Those divide the script.");
  const cut = m[2]!.search(/\n---\n/);
  const script = cut < 0 ? m[2]! : m[2]!.slice(0, cut);
  const scenes = script.split(/^### /m);
  const old = scenes[at.scene + 1];
  const changed = new EditRefused("This line changed since you opened the page. Copy your text, refresh, and try again.");
  if (at.scene < 0 || old === undefined) throw changed;
  const nl = old.indexOf("\n");
  let title = (nl < 0 ? old : old.slice(0, nl)).trim();
  const was = title;
  const blocks = nl < 0 ? [] : blocksOf(old.slice(nl));
  if (at.block === TITLE) {
    if (title !== before) throw changed;
    if (!after || after.includes("\n")) throw new EditRefused("A scene title is one line, and cannot be empty.");
    title = after;
  } else {
    const n = blocksOf(before).length;
    if (at.block < 0 || at.block > blocks.length || blocks.slice(at.block, at.block + n).join("\n\n") !== before) throw changed;
    blocks.splice(at.block, n, ...blocksOf(after));
    if (!blocks.length) throw new EditRefused("A scene needs at least one line.");
  }
  scenes[at.scene + 1] = `${title}\n\n${blocks.join("\n\n")}\n${at.scene + 2 < scenes.length ? "\n" : ""}`;
  return { raw: m[1]! + scenes.join("### ") + (cut < 0 ? "" : m[2]!.slice(cut)), scene: was };
}

export const saveEdit = (ws: string, id: string, at: { scene: number; block: number; before: string; after: string }): void =>
  saveEditIn(ws, id, packPath(ws, id), at, (raw) => void parsePack(id, raw));

/** check throws when the changed file could no longer be read, so it never replaces one that can. */
export function saveEditIn(ws: string, id: string, path: string, at: { scene: number; block: number; before: string; after: string }, check: (raw: string) => void): void {
  if (clean(at.before) === clean(at.after)) return;
  const next = editText(readFileSync(path, "utf8"), at);
  check(next.raw);
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, next.raw);
  try {
    // Recorded first: a change nobody could learn from would be lost without a trace.
    const edit: Edit = { at: new Date().toISOString(), pack: id, scene: next.scene, before: clean(at.before), after: clean(at.after) };
    appendFileSync(logOf(ws), `${JSON.stringify(edit)}\n`);
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

/** Oldest first. A damaged line throws: a lost edit must be seen, not skipped. */
export function readEdits(ws: string): Edit[] {
  if (!existsSync(logOf(ws))) return [];
  return readFileSync(logOf(ws), "utf8")
    .split("\n")
    .flatMap((line, i) => {
      if (!line.trim()) return [];
      try {
        return [editSchema.parse(JSON.parse(line))];
      } catch {
        throw new Error(`Line ${i + 1} of edits.jsonl cannot be read. Correct that line; the others are safe.`);
      }
    });
}

/** What the presenter ended up with: a line edited twice is one change, and an undone one is none. */
export function netEdits(edits: Edit[]): Edit[] {
  const out: Edit[] = [];
  for (const e of edits) {
    const same = (x: Edit): boolean => x.pack === e.pack;
    const undone = out.map((x) => same(x) && x.before === e.after && x.after === e.before).lastIndexOf(true);
    if (undone >= 0) {
      out.splice(undone, 1);
      continue;
    }
    const earlier = e.before ? out.filter((x) => same(x) && x.scene === e.scene && `\n\n${x.after}\n\n`.includes(`\n\n${e.before}\n\n`)).at(-1) : undefined;
    if (!earlier) {
      out.push({ ...e });
      continue;
    }
    earlier.after = clean(`\n\n${earlier.after}\n\n`.replace(`\n\n${e.before}\n\n`, () => `\n\n${e.after}\n\n`));
    earlier.at = e.at;
  }
  return out.filter((e) => e.before !== e.after);
}

export interface Voice {
  /** The newest edit the guide has taken in. Empty = none. */
  learned: string;
  text: string;
}

export function readVoice(ws: string, platform = ""): Voice | null {
  const path = voicePath(ws, platform);
  if (!existsSync(path)) return null;
  const m = readFileSync(path, "utf8").replace(/\r\n/g, "\n").match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  const head = m && z.object({ learned: z.string() }).safeParse(parse(m[1]!));
  if (!m || !head || !head.success) throw new Error('The voice guide must start with a --- block holding learned: "<date>"');
  return { learned: head.data.learned, text: m[2]!.trim() };
}

/** A post's edits are kept under "<story>/<platform>", a script's under its own name. */
export const editsOf = (all: Edit[], platform: string): Edit[] => all.filter((e) => (platform ? e.pack.endsWith(`/${platform}`) : !e.pack.includes("/")));

/** Edits made after the guide was last brought up to date. */
export function newEdits(ws: string, platform = ""): Edit[] {
  const since = readVoice(ws, platform)?.learned ?? "";
  return netEdits(editsOf(readEdits(ws), platform).filter((e) => e.at > since));
}
