import { and, asc, desc, eq, sql } from "drizzle-orm";
import { createHash, randomUUID } from "node:crypto";
import { db, initDb } from "../db/client.js";
import { bookNotes, bookTexts } from "../db/schema.js";
import type { Split } from "./split.js";

/** A point about the book and the words in it that back it. */
export interface Point {
  point: string;
  quote: string;
}
export interface ChapterNotes {
  points: Point[];
  /** Points thrown away because their quote is not in the chapter. */
  dropped: number;
}
export interface Concept {
  kind: "theme" | "character" | "idea";
  name: string;
  explanation: string;
  evidence: Array<{ chapter: number; quote: string }>;
}
/** One step of the whole story, told from start to end. */
export interface OverviewPoint extends Point {
  chapter: number;
}
export interface BookConcepts {
  /** The full book in short. */
  overview: OverviewPoint[];
  concepts: Concept[];
  dropped: number;
}

/** Everything about a stored text except the text itself, which can be megabytes. */
export interface BookTextInfo {
  id: string;
  fileName: string;
  editionNote: string;
  split: Split;
  createdAt: Date;
}

const info = {
  id: bookTexts.id,
  fileName: bookTexts.fileName,
  editionNote: bookTexts.editionNote,
  splitJson: bookTexts.chaptersJson,
  createdAt: bookTexts.createdAt,
};

let ready = false;
function ensureTables(): void {
  if (ready) return;
  initDb();
  ready = true;
}

/** The newest text of a book. Older ones stay on record but are not used. */
export function currentText(tenantSlug: string, bookKey: string): BookTextInfo | null {
  ensureTables();
  const row = db
    .select(info)
    .from(bookTexts)
    .where(and(eq(bookTexts.tenantSlug, tenantSlug), eq(bookTexts.bookKey, bookKey)))
    .orderBy(desc(bookTexts.createdAt), sql`rowid DESC`)
    .limit(1)
    .get();
  if (!row) return null;
  const { splitJson, ...rest } = row;
  return { ...rest, split: JSON.parse(splitJson) as Split };
}

export function fullText(textId: string): string {
  ensureTables();
  return db.select({ text: bookTexts.text }).from(bookTexts).where(eq(bookTexts.id, textId)).get()?.text ?? "";
}

/** Store a text. The same file again keeps its summaries and takes the new edition note. */
export function saveText(
  tenantSlug: string,
  bookKey: string,
  t: { fileName: string; text: string; editionNote: string; split: Split }
): { id: string; known: boolean } {
  ensureTables();
  const sha256 = createHash("sha256").update(t.text).digest("hex");
  const latest = currentText(tenantSlug, bookKey);
  const same = latest && db.select({ sha: bookTexts.sha256 }).from(bookTexts).where(eq(bookTexts.id, latest.id)).get()?.sha === sha256;
  if (same) {
    db.update(bookTexts).set({ editionNote: t.editionNote }).where(eq(bookTexts.id, latest.id)).run();
    return { id: latest.id, known: true };
  }
  const id = randomUUID().slice(0, 8);
  db.insert(bookTexts)
    .values({ id, tenantSlug, bookKey, fileName: t.fileName, sha256, editionNote: t.editionNote, text: t.text, chaptersJson: JSON.stringify(t.split), createdAt: new Date() })
    .run();
  return { id, known: false };
}

/** Chapter 0 holds what covers the whole book: its short telling and core concepts. */
export const CONCEPTS = 0;

export function saveNotes(textId: string, chapter: number, payload: ChapterNotes | BookConcepts, model: string): void {
  ensureTables();
  const row = { payloadJson: JSON.stringify(payload), model, createdAt: new Date() };
  db.insert(bookNotes)
    .values({ id: randomUUID().slice(0, 8), textId, chapter, ...row })
    .onConflictDoUpdate({ target: [bookNotes.textId, bookNotes.chapter], set: row })
    .run();
}

export function dropConcepts(textId: string): void {
  db.delete(bookNotes).where(and(eq(bookNotes.textId, textId), eq(bookNotes.chapter, CONCEPTS))).run();
}

export interface Notes {
  chapters: Map<number, ChapterNotes>;
  concepts: BookConcepts | null;
  /** Changes with every finished or redone part, so old reviews do not carry over. */
  version: string;
  models: string[];
}

export function notesOf(textId: string): Notes {
  ensureTables();
  const rows = db.select().from(bookNotes).where(eq(bookNotes.textId, textId)).orderBy(asc(bookNotes.chapter)).all();
  const chapters = new Map<number, ChapterNotes>();
  let concepts: BookConcepts | null = null;
  for (const r of rows) {
    if (r.chapter === CONCEPTS) concepts = JSON.parse(r.payloadJson) as BookConcepts;
    else chapters.set(r.chapter, JSON.parse(r.payloadJson) as ChapterNotes);
  }
  const newest = Math.max(0, ...rows.map((r) => r.createdAt.getTime()));
  return { chapters, concepts, version: `${textId}.${newest.toString(36)}`, models: [...new Set(rows.map((r) => r.model))] };
}

/** What a finished summary is called when the operator reviews it. Null until it is finished. */
export function summaryVersion(tenantSlug: string, bookKey: string): string | null {
  const text = currentText(tenantSlug, bookKey);
  if (!text) return null;
  const notes = notesOf(text.id);
  return notes.concepts ? notes.version : null;
}
