/**
 * Shows: one book on its way to the channel. Everything the team made for it
 * is one file, OUTPUT_ROOT/<workspace>/shows/<id>/show.yaml, with its pictures
 * beside it. Scripts are Packs that name the show and the part.
 *
 * What the presenter decided is one line per decision in shows/decisions.jsonl,
 * only ever added to. An approval holds the fingerprint of what was read: when
 * the text changes afterwards, the approval no longer counts.
 */
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { findQuote } from "../pack/quote.js";
import { listPacks, type Pack } from "../pack/store.js";
import { OUTPUT_ROOT } from "../render/renderer.js";

const text = z.string().trim().min(1);
// Strict: a misspelt field or a stray comma must be reported, not drop words from a page.
const titled = z.strictObject({ title: text, text });
const picture = z.string().regex(/^[a-z0-9-]+\.(png|jpg)$/, "use a png or jpg beside show.yaml").optional();

const showSchema = z.strictObject({
  title: text,
  titleMy: z.string().default(""),
  author: text,
  length: text,
  pitch: text,
  rank: z.number().default(99),
  /** What must be settled first. While it is set, nothing in this book can be approved. */
  hold: z.string().default(""),
  cover: picture,
  why: z.strictObject({ verdict: text, reasons: z.array(titled).min(1), listener: z.string().default(""), careful: z.array(text).default([]) }),
  inspiration: z
    .strictObject({
      question: text,
      questionMy: z.string().default(""),
      today: z.string().default(""),
      moments: z.array(titled.extend({ quote: z.string().default(""), part: z.number().optional() })).min(1),
      voice: z.array(text).default([]),
    })
    .optional(),
  book: z
    .strictObject({
      short: text,
      checked: z.string().default(""),
      /** Where original.txt came from. */
      source: z.string().default(""),
      /** Where to read the original when it may not be kept here. */
      originalUrl: z.string().regex(/^https:\/\//, "use an https address").optional(),
      /** heading = the chapter's own title line in original.txt */
      chapters: z.array(titled.extend({ heading: text.optional() })).min(1),
      people: z.array(z.strictObject({ name: text, my: z.string().default(""), who: text })).default([]),
    })
    .optional(),
  plan: z
    .strictObject({
      rule: z.string().default(""),
      openingMy: z.string().default(""),
      parts: z
        .array(
          z.strictObject({
            title: text,
            titleMy: z.string().default(""),
            art: picture,
            chapters: z.array(z.number()).default([]),
            /** Left out until it is measured. */
            minutes: z.number().positive().optional(),
            opens: text,
            tells: z.array(text).default([]),
            stops: text,
          })
        )
        .min(1),
    })
    .optional(),
  launch: z
    .strictObject({
      order: z.array(text).min(1),
      titles: z.array(text).min(1),
      descriptionMy: z.string().default(""),
      clips: z.array(titled.extend({ part: z.number().optional() })).default([]),
      askMy: z.string().default(""),
      rights: z.array(text).default([]),
    })
    .optional(),
});

export type Show = z.infer<typeof showSchema> & { id: string };
export type ShowEntry = { id: string; show: Show } | { id: string; error: string };

const ID = /^[a-z0-9-]+$/;
const dirOf = (ws: string): string => join(OUTPUT_ROOT, ws, "shows");

export function parseShow(id: string, raw: string): Show {
  const r = showSchema.safeParse(parse(raw));
  if (!r.success) throw new Error(r.error.issues.map((i) => `${i.path.join(".") || "file"}: ${i.message}`).join("; "));
  return { ...r.data, id };
}

/** Best first, as the team ranked them. A file that cannot be read stays in the list, with the reason. */
export function listShows(ws: string): ShowEntry[] {
  const dir = dirOf(ws);
  if (!ws || !existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((id) => statSync(join(dir, id)).isDirectory())
    .sort()
    .map((id): ShowEntry => {
      try {
        if (!ID.test(id)) throw new Error("use only a-z, 0-9 and - in the folder name");
        return { id, show: parseShow(id, readFileSync(join(dir, id, "show.yaml"), "utf8")) };
      } catch (err) {
        return { id, error: err instanceof Error ? err.message : String(err) };
      }
    })
    .sort((a, b) => ("show" in a ? a.show.rank : 999) - ("show" in b ? b.show.rank : 999));
}

export interface OriginalChapter {
  n: number;
  heading: string;
  words: number;
  text: string;
}

/**
 * The complete original book, from original.txt beside show.yaml, cut at the
 * headings show.yaml names. Null = no file. A heading that is not there
 * throws: a book with a missing chapter must not look complete.
 */
export function originalOf(ws: string, show: Show): OriginalChapter[] | null {
  const file = join(dirOf(ws), show.id, "original.txt");
  if (!show.book || !existsSync(file)) return null;
  let raw = readFileSync(file, "utf8").replace(/\r\n?/g, "\n");
  const end = /^\*\*\* ?END OF .*$/m.exec(raw); // Project Gutenberg's licence follows
  if (end) raw = raw.slice(0, end.index);
  // From the last chapter back, so a contents page is never taken for the chapters.
  const out: OriginalChapter[] = [];
  let stop = raw.length;
  for (let i = show.book.chapters.length - 1; i >= 0; i--) {
    const heading = show.book.chapters[i]!.heading;
    if (!heading) throw new Error(`chapter ${i + 1} has no heading in show.yaml, so it cannot be found in original.txt`);
    const at = raw.slice(0, stop).lastIndexOf(`\n${heading}\n`);
    if (at < 0) throw new Error(`"${heading}" is not in original.txt, or is out of order`);
    const body = raw.slice(at + heading.length + 2, stop).trim();
    out.unshift({ n: i + 1, heading, words: body.split(/\s+/).filter(Boolean).length, text: body });
    stop = at;
  }
  return out;
}

export interface Passage {
  chapter: number;
  text: string;
}

/**
 * What each scene of a script retells, word for word from the original.
 * Null = the book is not on file, or nobody matched this script to it.
 * Words that are not in the chapter throw: a wrong passage is worse than none.
 */
export function passagesOf(ws: string, show: Show, pack: Pack): Passage[][] | null {
  const book = pack.original && originalOf(ws, show);
  if (!book) return null;
  if (pack.original!.length !== pack.parts.length) {
    throw new Error(`the script has ${pack.parts.length} scenes, but passages for ${pack.original!.length}`);
  }
  return pack.original!.map((scene, i) =>
    scene.map(({ chapter, from, to }) => {
      const text = book[chapter - 1]?.text ?? "";
      const start = findQuote(text, from);
      const end = start && findQuote(text.slice(start[0]), to);
      if (!start || !end) throw new Error(`scene ${i + 1}: "${start ? to : from}" is not in chapter ${chapter}${start ? " after the first words" : ""}`);
      // Take in the punctuation around the words: an opening quote mark, a closing full stop.
      const a = start[0] - (/[“‘"_(]*$/.exec(text.slice(0, start[0]))?.[0].length ?? 0);
      const z = start[0] + end[1];
      return { chapter, text: text.slice(a, z + (/^[^\s\p{L}\p{N}]*/u.exec(text.slice(z))?.[0].length ?? 0)) };
    })
  );
}

/** A show's scripts by part number. When two files name the same part, the newest counts. */
export function scriptsOf(ws: string, id: string): Map<number, Pack> {
  const out = new Map<number, Pack>();
  for (const e of listPacks(ws)) {
    if ("pack" in e && e.pack.show === id && e.pack.part && !out.has(e.pack.part)) out.set(e.pack.part, e.pack);
  }
  return out;
}

// ── Decisions ────────────────────────────────────────────────────────────
const decisionSchema = z.object({
  at: z.string(),
  show: z.string(),
  /** why, inspiration, book, plan, launch, rights, script-<part>, or video-<part> for its times and "posted" */
  section: z.string(),
  action: z.enum(["choose", "approve", "change", "times", "posted"]),
  note: z.string().default(""),
  print: z.string(),
});
export type Decision = z.infer<typeof decisionSchema>;

const fileOf = (ws: string): string => join(dirOf(ws), "decisions.jsonl");

/** Oldest first. A damaged line throws: a lost decision must be seen, not skipped. */
export function readDecisions(ws: string): Decision[] {
  if (!existsSync(fileOf(ws))) return [];
  return readFileSync(fileOf(ws), "utf8")
    .split("\n")
    .flatMap((line, i) => {
      if (!line.trim()) return [];
      try {
        return [decisionSchema.parse(JSON.parse(line))];
      } catch {
        throw new Error(`Line ${i + 1} of shows/decisions.jsonl cannot be read. Correct that line; the others are safe.`);
      }
    });
}

export function addDecision(ws: string, d: Omit<Decision, "at">): void {
  mkdirSync(dirOf(ws), { recursive: true });
  appendFileSync(fileOf(ws), `${JSON.stringify({ at: new Date().toISOString(), ...d })}\n`);
}

export function chosenId(decisions: Decision[]): string | null {
  return decisions.filter((d) => d.action === "choose").at(-1)?.show ?? null;
}

/** What a section says, for its fingerprint. Undefined = the team has not made it. */
export function sectionContent(show: Show, scripts: Map<number, Pack>, section: string): unknown {
  const script = section.match(/^script-(\d{1,3})$/);
  if (script) {
    const p = scripts.get(Number(script[1]));
    return p && { title: p.title, parts: p.parts, behind: p.behind };
  }
  switch (section) {
    case "why":
    case "inspiration":
    case "book":
    case "plan":
    case "launch":
      return show[section];
    case "rights":
      // Undefined without a list: nothing to check must never look like checked.
      return show.launch?.rights.length ? show.launch.rights : undefined;
    default:
      return undefined;
  }
}

export const printOf = (content: unknown): string =>
  createHash("sha256").update(JSON.stringify(content)).digest("hex").slice(0, 16);

export type SectionState =
  | { is: "none" }
  /** `after` = it changed since this decision. */
  | { is: "yours"; print: string; after?: Decision }
  | { is: "approved"; print: string; by: Decision }
  | { is: "asked"; print: string; by: Decision };

export function sectionState(show: Show, scripts: Map<number, Pack>, decisions: Decision[], section: string): SectionState {
  const content = sectionContent(show, scripts, section);
  if (content === undefined) return { is: "none" };
  const print = printOf(content);
  const last = decisions.filter((d) => d.show === show.id && d.section === section && d.action !== "choose").at(-1);
  if (!last) return { is: "yours", print };
  if (last.print !== print) return { is: "yours", print, after: last };
  return { is: last.action === "approve" ? "approved" : "asked", print, by: last };
}
