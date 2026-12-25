import { and, desc, eq, sql } from "drizzle-orm";
import { bookKey, currentChecks, findSubject, RIGHTS_ITEMS } from "../checks/checks.js";
import { bookRightsSchema, readingDecision } from "../channel/rights.js";
import { env } from "../config.js";
import { costUsd, INPUT_PRICE_PER_1M, OUTPUT_PRICE_PER_1M } from "../cost/usage.js";
import { db } from "../db/client.js";
import { books, dossiers, jobs } from "../db/schema.js";
import { shortReason } from "../render/renderer.js";
import { loadTenant } from "../tenants/loader.js";
import { splitChapters } from "./split.js";
import { CONCEPTS, currentText, dropConcepts, fullText, notesOf, saveNotes, saveText, type BookTextInfo } from "./store.js";
import { findConcepts, pieces, summarizeChapter, type Ask } from "./summarize.js";

/**
 * /book: the text of a book, its chapter summaries and core concepts.
 *
 * Nothing is sent to the AI until the operator sends "run", and a run stops
 * at the token limit. Each finished chapter is saved at once.
 */
export const MAX_FILE_BYTES = 5 * 1024 * 1024;

const n = (x: number): string => x.toLocaleString("en-US");
const count = (x: number, one: string): string => `${n(x)} ${one}${x === 1 ? "" : "s"}`;

// ── Which books may be read ─────────────────────────────────────────────

/** The newest rights note on file: the latest scout's, else the shelf's. */
function rightsOf(tenantSlug: string, key: string): unknown {
  const scouts = db
    .select({ raw: dossiers.payloadJson })
    .from(dossiers)
    .innerJoin(jobs, eq(jobs.id, dossiers.jobId))
    .where(and(eq(jobs.tenantSlug, tenantSlug), eq(dossiers.kind, "scout")))
    .orderBy(desc(dossiers.createdAt), sql`dossiers.rowid DESC`)
    .all();
  for (const s of scouts) {
    const list = (JSON.parse(s.raw) as { books?: Array<{ title?: string; author?: string; rights?: unknown }> }).books ?? [];
    const hit = list.find((b) => b.title && bookKey(b.title, b.author ?? "") === key);
    if (hit) return hit.rights;
  }
  const shelf = db.select().from(books).where(eq(books.tenantSlug, tenantSlug)).all().find((b) => bookKey(b.title, b.author) === key);
  return shelf ? JSON.parse(shelf.rightsJson) : {};
}

interface Gate {
  /** Why the text may not be read, or "". */
  refusal: string;
  editionNote: string;
}

/** Edition checked, no rights problem found, and dm's own rule allows a full reading. */
function gate(tenantSlug: string, key: string): Gate {
  const checks = currentChecks(tenantSlug, "book", key);
  const edition = checks.get("edition");
  const editionNote = edition?.result === "ok" ? edition.note : "";
  const problem = RIGHTS_ITEMS.find((r) => checks.get(r.item)?.result === "problem");
  if (problem) return { editionNote, refusal: `You found a rights problem: ${problem.name}.` };
  if (!editionNote) {
    return { editionNote, refusal: `Check the exact edition first, so dm knows which text this is:\n/check ${key} 2 <publisher and year> <link>` };
  }
  const rights = bookRightsSchema.safeParse(rightsOf(tenantSlug, key) ?? {});
  const rule = readingDecision(rights.success ? rights.data : bookRightsSchema.parse({}), loadTenant(tenantSlug).channel);
  if (!rule.allowed) return { editionNote, refusal: `dm’s own rule says commentary only: ${rule.reason.split(" — ")[0]}.` };
  return { editionNote, refusal: "" };
}

// ── Estimate ────────────────────────────────────────────────────────────

/** About 4 letters a token in Latin script. Burmese takes about one each. */
const tokensOf = (text: string): number => {
  const burmese = text.match(/[\u1000-\u109F]/g)?.length ?? 0;
  return Math.ceil((text.length - burmese) / 4 + burmese);
};
const CHAPTER_OUT = 1500;
const CONCEPT_OUT = 5000;
const PROMPT = 350;

export interface Estimate {
  calls: number;
  input: number;
  output: number;
}

function chapterCost(text: string): Estimate {
  const calls = Math.max(1, pieces(text).length);
  return { calls, input: tokensOf(text) + calls * PROMPT, output: calls * CHAPTER_OUT };
}
/** The concept call reads the points of every chapter, about 350 tokens each. */
const conceptCost = (chapters: number): Estimate => ({ calls: 1, input: chapters * 350 + PROMPT, output: CONCEPT_OUT });

export function estimate(text: BookTextInfo, full: string): Estimate {
  const notes = notesOf(text.id);
  const parts = text.split.chapters.filter((c) => !notes.chapters.has(c.n)).map((c) => chapterCost(full.slice(c.start, c.end)));
  if (parts.length || !notes.concepts) parts.push(conceptCost(text.split.chapters.length));
  return parts.reduce((a, b) => ({ calls: a.calls + b.calls, input: a.input + b.input, output: a.output + b.output }), { calls: 0, input: 0, output: 0 });
}

function estimateLines(e: Estimate): string[] {
  const usd = costUsd(e.input, e.output, INPUT_PRICE_PER_1M(), OUTPUT_PRICE_PER_1M());
  return [
    `Left to do: about ${count(e.calls, "AI call")}, ${n(e.input)} tokens in and ${n(e.output)} out. This is an estimate: retries and AI thinking add to it.`,
    usd > 0 ? `At your prices: about $${usd.toFixed(2)}.` : "No dollar figure: your AI prices are not set (LLM_COST_USD_PER_1M_INPUT and _OUTPUT).",
    `A run stops at ${n(env.BOOK_RUN_MAX_TOKENS)} tokens (BOOK_RUN_MAX_TOKENS).${
      e.input + e.output > env.BOOK_RUN_MAX_TOKENS ? " This one will need more than one run." : ""
    }`,
  ];
}

// ── Sending a text ──────────────────────────────────────────────────────

/** UTF-8 only: a wrong guess at the encoding would corrupt every quote. */
export function decodeText(bytes: Uint8Array): string {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("The file is not UTF-8 text. Save it as plain text, UTF-8, and send it again.");
  }
  if (text.includes("\0")) throw new Error("This is not a plain text file.");
  return text.replace(/\r\n?/g, "\n");
}

export function addText(tenantSlug: string, id: string, fileName: string, bytes: Uint8Array): string {
  const s = findSubject(tenantSlug, id);
  if (s?.kind !== "book") return `No book "${id}" in workspace "${tenantSlug}". The ID is on its dashboard page.`;
  if (isRunning(tenantSlug, s.id)) return `⚠️ Not saved: a run is reading the current text. Stop it first: /book ${s.id} stop`;
  const g = gate(tenantSlug, s.id);
  if (g.refusal) return `⚠️ Not saved. ${g.refusal}`;
  const text = decodeText(bytes);
  const split = splitChapters(text);
  if (split.chapters.length < 2) {
    return "⚠️ Not saved: dm could not find the chapters. Each one needs its own heading line, like “Chapter 1”, with an empty line before it.";
  }
  const saved = saveText(tenantSlug, s.id, { fileName, text, editionNote: g.editionNote, split });
  return `${saved.known ? "📖 Same text as before, so its summaries stay." : "📖 Text saved."}\n\n${statusText(tenantSlug, s.id, s.title)}`;
}

function statusText(tenantSlug: string, key: string, title: string): string {
  const text = currentText(tenantSlug, key);
  if (!text) {
    const g = gate(tenantSlug, key);
    return [
      title,
      "",
      "No text on file.",
      g.refusal ? `⚠️ ${g.refusal}` : `Send the edition you checked as a .txt file, with this caption:\n/book ${key}`,
    ].join("\n");
  }
  const { chapters, wordsLeftOut, warnings } = text.split;
  const notes = notesOf(text.id);
  const e = estimate(text, fullText(text.id));
  const running = isRunning(tenantSlug, key);
  return [
    title,
    `Edition you checked: ${text.editionNote}`,
    "",
    `${count(chapters.length, "chapter")}, ${n(chapters.reduce((a, c) => a + c.words, 0))} words. ${n(wordsLeftOut)} words are outside any chapter (title page, preface, licence) and will not be read.`,
    ...chapters.map((c) => `${c.n}. ${notes.chapters.has(c.n) ? "✅" : "▫️"} ${c.title}, ${n(c.words)} words`),
    ...(warnings.length ? ["", ...warnings.map((w) => `⚠️ ${w}`)] : []),
    "",
    ...(running
      ? [`Running now. Stop it: /book ${key} stop`]
      : e.calls
        ? [...estimateLines(e), "", `Chapters look right? The text then goes to your AI provider: /book ${key} run`]
        : [`Finished. Read it in Work, on the book’s page, stage 2.`, `Redo one chapter: /book ${key} redo <number>`]),
  ].join("\n");
}

// ── Runs ────────────────────────────────────────────────────────────────

/** Runs in this process. A restart ends them; "run" again picks up what is left. */
const running = new Map<string, { stop: boolean; done: Promise<void> }>();
const runKey = (tenantSlug: string, key: string): string => `${tenantSlug}/${key}`;
export const isRunning = (tenantSlug: string, key: string): boolean => running.has(runKey(tenantSlug, key));
/** Resolves when no run is left. For tests. */
export const runsDone = async (): Promise<void> => void (await Promise.all([...running.values()].map((r) => r.done)));

export type Notify = (text: string) => Promise<void>;

async function runAll(
  tenantSlug: string,
  key: string,
  title: string,
  text: BookTextInfo,
  redo: number | null,
  state: { stop: boolean },
  notify: Notify,
  ask?: Ask
): Promise<void> {
  const full = fullText(text.id);
  const body = (c: { start: number; end: number }): string => full.slice(c.start, c.end);
  let used = 0;
  let finished = 0;
  const opts = { onUsage: (u: { promptTokens: number; completionTokens: number }) => void (used += u.promptTokens + u.completionTokens) };
  const todo = text.split.chapters.filter((c) => (redo ? c.n === redo : !notesOf(text.id).chapters.has(c.n)));
  const progress = (): string => `${notesOf(text.id).chapters.size} of ${text.split.chapters.length} chapters are done. This run used ${n(used)} tokens.`;
  const goOn = `Continue: /book ${key} run`;

  /** Null = go ahead. Asked before every call, so a problem you record mid-run counts. */
  const halt = (next: Estimate): string | null => {
    if (state.stop) return "Stopped by you.";
    const g = gate(tenantSlug, key);
    if (g.refusal) return `Stopped. ${g.refusal}`;
    if (used + next.input + next.output > env.BOOK_RUN_MAX_TOKENS) return `Stopped at the limit of ${n(env.BOOK_RUN_MAX_TOKENS)} tokens a run.`;
    return null;
  };

  let at = "";
  try {
    for (const c of todo) {
      at = c.title;
      const why = halt(chapterCost(body(c)));
      if (why) return await notify(`⏹ ${title}\n${why}\n${progress()}\n${goOn}`);
      const before = used;
      const result = await summarizeChapter(c, body(c), opts, ask);
      // Some providers report no usage. Count the estimate, or the limit would never bite.
      if (used === before) used += chapterCost(body(c)).input + CHAPTER_OUT;
      saveNotes(text.id, c.n, result, env.LLM_MODEL);
      dropConcepts(text.id); // they were drawn from other notes
      finished += 1;
      if (finished % 10 === 0 && finished < todo.length) await notify(`📖 ${title}: ${progress()}`);
    }
    const notes = notesOf(text.id);
    if (notes.chapters.size < text.split.chapters.length) {
      return await notify(`📖 ${title}\n${progress()}\nThe full-book summary and core concepts come after every chapter is done. ${goOn}`);
    }
    at = "the full-book summary";
    const empty = text.split.chapters.filter((c) => !notes.chapters.get(c.n)?.points.length);
    if (empty.length === text.split.chapters.length) {
      return await notify(`⚠️ ${title}\nNo chapter kept a single point: none of the AI’s quotes were in the text. The full-book summary was not made.\n${progress()}`);
    }
    if (!notes.concepts) {
      const why = halt(conceptCost(text.split.chapters.length));
      if (why) return await notify(`⏹ ${title}\n${why}\n${progress()}\n${goOn}`);
      const result = await findConcepts(
        text.split.chapters.map((c) => ({ n: c.n, title: c.title, text: body(c), notes: notes.chapters.get(c.n)! })),
        opts,
        ask
      );
      saveNotes(text.id, CONCEPTS, result, env.LLM_MODEL);
    }
    const end = notesOf(text.id);
    const points = [...end.chapters.values()].reduce((a, c) => a + c.points.length, 0);
    const dropped = [...end.chapters.values()].reduce((a, c) => a + c.dropped, 0) + (end.concepts?.dropped ?? 0);
    await notify(
      [
        `📖 ${title}: summaries are finished.`,
        `${count(points, "chapter point")}, ${count(end.concepts?.overview.length ?? 0, "full-book point")} and ${count(end.concepts?.concepts.length ?? 0, "core concept")}, each with a quote from the text. ${n(dropped)} dropped because no quote backed them.`,
        ...(empty.length ? [`⚠️ Nothing kept for: ${empty.map((c) => `${c.n}. ${c.title}`).join("; ")}`] : []),
        `This run used ${n(used)} tokens.`,
        "A quote proves the passage exists, not that the point reads it correctly. Read it in Work, on the book’s page, stage 2.",
      ].join("\n")
    );
  } catch (err) {
    console.error(`[book] ${key} failed at ${at}:`, err);
    await notify(`❌ ${title}: stopped at ${at}.\n${shortReason(err)}\n${progress()} Nothing finished was lost.\n${goOn}`);
  }
}

/** `/book <id> [run | stop | redo <n>]`, start to finish. Returns the reply; a run reports through `notify`. */
export function runBook(tenantSlug: string, arg: string, notify: Notify, ask?: Ask): string {
  const m = arg.trim().match(/^(\S+)(?:\s+(run|stop|redo)(?:\s+(\d{1,3}))?)?$/i);
  if (!m) return "Usage: /book <id> to see it, /book <id> run, /book <id> stop, /book <id> redo <chapter number>.\nTo add a text, send a .txt file with the caption /book <id>.";
  const s = findSubject(tenantSlug, m[1]!.toLowerCase());
  if (s?.kind !== "book") return `No book "${m[1]}" in workspace "${tenantSlug}". The ID is on its dashboard page.`;
  const verb = m[2]?.toLowerCase();
  if (!verb) return statusText(tenantSlug, s.id, s.title);

  const current = running.get(runKey(tenantSlug, s.id));
  if (verb === "stop") {
    if (!current) return "Nothing is running for this book.";
    current.stop = true;
    return "⏹ Stopping after the chapter it is on. That chapter is still paid for and saved.";
  }
  if (running.size) return `⚠️ A run is already going. Wait for it, or stop it with /book <id> stop.`;
  const text = currentText(tenantSlug, s.id);
  if (!text) return statusText(tenantSlug, s.id, s.title);
  const g = gate(tenantSlug, s.id);
  if (g.refusal) return `⚠️ Not started. ${g.refusal}`;
  if (g.editionNote !== text.editionNote) {
    return `⚠️ Not started: you changed the edition check after sending this text.\nText is for: ${text.editionNote}\nYou now say: ${g.editionNote}\nSend the right .txt again with the caption /book ${s.id}`;
  }
  const redo = verb === "redo" ? Number(m[3] ?? 0) : null;
  const chapter = redo === null ? null : text.split.chapters.find((c) => c.n === redo);
  if (redo !== null && !chapter) return `⚠️ Not started: say which chapter, 1 to ${text.split.chapters.length}. /book ${s.id} redo <number>`;
  const e = estimate(text, fullText(text.id));
  if (redo === null && !e.calls) return statusText(tenantSlug, s.id, s.title);

  const state = { stop: false, done: Promise.resolve() };
  running.set(runKey(tenantSlug, s.id), state);
  state.done = runAll(tenantSlug, s.id, s.title, text, redo, state, notify, ask)
    .catch((err) => console.error(`[book] ${s.id} report not delivered:`, err))
    .finally(() => running.delete(runKey(tenantSlug, s.id)));
  return [
    `📖 Started: ${s.title}`,
    ...(chapter ? [`Redoing ${chapter.n}. ${chapter.title}, then the full-book summary and core concepts.`] : estimateLines(e)),
    `Stop it: /book ${s.id} stop`,
  ].join("\n");
}
