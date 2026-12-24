import { and, desc, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { db, initDb } from "../db/client.js";
import { books, bookStage, type BookStage } from "../db/schema.js";
import { bookRightsSchema, readingDecision, type BookRights } from "./rights.js";
import type { ScoutReport, ScoutBook } from "./scout.js";

/**
 * The Book Shelf (FACTORY.md Phase D) — the channel workspace's read-only
 * record of every book the scout found and how far each one has moved.
 *
 * Every rule lives in CODE (AGENT.md rule 3), never in a prompt:
 *  - stages only move forward (`scouted → … → published`, one-way);
 *  - reaching `script_ready` or beyond requires a FULL-READING decision
 *    recomputed from the rights record at decision time — verification
 *    that has gone stale ages to `unknown`, so a book can fall out of
 *    eligibility between two visits;
 *  - `script_ready` and beyond also need every rights item checked by the
 *    operator (/check): the rights record above is AI-written;
 *  - a re-scout refreshes rights/source/rank but NEVER resets the stage;
 *  - unknown/in-copyright books stay `commentary only` for ever.
 */

export const BOOK_STAGES = bookStage;
export type { BookStage };

const STAGE_INDEX: Record<BookStage, number> = {
  scouted: 0,
  shortlisted: 1,
  episode_plan: 2,
  script_ready: 3,
  recorded: 4,
  published: 5,
};

export function isStage(v: string): v is BookStage {
  return Object.prototype.hasOwnProperty.call(STAGE_INDEX, v);
}

export function stageIndex(s: BookStage): number {
  return STAGE_INDEX[s];
}

/** Channel policy shape `readingDecision` needs (staleAfterDays). */
type ChannelRights = { rights: { staleAfterDays: number } } | null;

export interface ShelfBook {
  id: string;
  tenantSlug: string;
  title: string;
  author: string;
  rights: BookRights;
  stage: BookStage;
  sourceUrl: string;
  scoutRank: number;
  /** Job that last changed the row — the scout job at first. */
  jobId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

function toBook(row: typeof books.$inferSelect): ShelfBook {
  let rights: BookRights;
  try {
    rights = bookRightsSchema.parse(JSON.parse(row.rightsJson));
  } catch {
    // Corrupt/legacy JSON → the conservative record: everything unknown.
    rights = bookRightsSchema.parse({});
  }
  return {
    id: row.id,
    tenantSlug: row.tenantSlug,
    title: row.title,
    author: row.author,
    rights,
    stage: row.stage,
    sourceUrl: row.sourceUrl,
    scoutRank: row.scoutRank,
    jobId: row.jobId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Resolve a `/stage <book> …` reference: exact shelf id first, then a
 * title/author substring. Ambiguity is an ERROR (never a silent guess).
 */
export function findBook(tenantSlug: string, ref: string): ShelfBook | null {
  initDb();
  const byId = db
    .select()
    .from(books)
    .where(and(eq(books.tenantSlug, tenantSlug), eq(books.id, ref)))
    .get();
  if (byId) return toBook(byId);

  const needle = ref.trim().toLowerCase();
  const hits = db
    .select()
    .from(books)
    .where(eq(books.tenantSlug, tenantSlug))
    .all()
    .filter(
      (r) =>
        r.title.toLowerCase().includes(needle) ||
        r.author.toLowerCase().includes(needle)
    );
  const only = hits[0];
  if (hits.length === 1 && only) return toBook(only);
  if (hits.length > 1) {
    throw new Error(
      `"${ref}" matches ${hits.length} books — use the shelf id: ${hits
        .map((h) => h.id)
        .join(", ")}`
    );
  }
  return null;
}

/**
 * Create-or-refresh one scout book on the shelf. Existing rows keep their
 * stage (a re-scout can never demote a shortlisted book back to scouted).
 */
export function shelveBook(
  b: ScoutBook,
  tenantSlug: string,
  jobId: string | null,
  now: Date = new Date()
): "created" | "updated" {
  initDb();
  const existing = db
    .select()
    .from(books)
    .where(
      and(
        eq(books.tenantSlug, tenantSlug),
        eq(books.title, b.title),
        eq(books.author, b.author)
      )
    )
    .get();
  const rightsJson = JSON.stringify(b.rights);
  if (existing) {
    db.update(books)
      .set({ rightsJson, sourceUrl: b.source.url, scoutRank: b.rank, jobId, updatedAt: now })
      .where(eq(books.id, existing.id))
      .run();
    return "updated";
  }
  db.insert(books)
    .values({
      id: randomUUID().slice(0, 8),
      tenantSlug,
      title: b.title,
      author: b.author,
      rightsJson,
      stage: "scouted",
      sourceUrl: b.source.url,
      scoutRank: b.rank,
      jobId,
      createdAt: now,
      updatedAt: now,
    })
    .run();
  return "created";
}

/** Shelve a whole scout report; returns create/update counts for the log. */
export function shelveReport(
  report: ScoutReport,
  tenantSlug: string,
  jobId: string | null,
  now: Date = new Date()
): { created: number; updated: number } {
  let created = 0;
  let updated = 0;
  for (const b of report.books) {
    if (shelveBook(b, tenantSlug, jobId, now) === "created") created += 1;
    else updated += 1;
  }
  return { created, updated };
}

const notChecked = (open: readonly string[]): string => `not checked by you yet: ${open.join(", ")}`;

export type StageResult =
  | { ok: true; stage: BookStage }
  | { ok: false; reason: string };

/**
 * The stage gate. Pure: book + target stage + channel policy in, decision
 * out — the DB write happens in `setStage` only after this says yes.
 */
export function advanceStage(
  book: ShelfBook,
  to: string,
  channel: ChannelRights,
  /** Rights items the operator has not passed, from openRights(). Required, so no caller can skip it. */
  open: readonly string[],
  now: Date = new Date()
): StageResult {
  if (!isStage(to)) {
    return {
      ok: false,
      reason: `unknown stage "${to}" — use one of: ${BOOK_STAGES.join(", ")}`,
    };
  }
  const from = stageIndex(book.stage);
  const target = stageIndex(to);
  if (target <= from) {
    return {
      ok: false,
      reason: `already at "${book.stage}" — stages only move forward (${BOOK_STAGES.join(" → ")})`,
    };
  }
  // The rights gate: script_ready and everything after it is a full-reading
  // commitment. Recomputed here (not read from a stored flag) so stale
  // verification ages the book back to commentary-only at exactly this step.
  if (target >= stageIndex("script_ready")) {
    const decision = readingDecision(book.rights, channel, now);
    if (!decision.allowed) {
      return {
        ok: false,
        reason: `${decision.mode.replace("-", " ")}: ${decision.reason} — "${book.title}" cannot reach "${to}"`,
      };
    }
    if (open.length) return { ok: false, reason: notChecked(open) };
  }
  return { ok: true, stage: to };
}

/** Persist a gate-approved stage change. `jobId` omitted → keep the old one. */
export function setStage(
  id: string,
  stage: BookStage,
  jobId?: string | null,
  now: Date = new Date()
): void {
  initDb();
  db.update(books)
    .set({ stage, updatedAt: now, ...(jobId !== undefined ? { jobId } : {}) })
    .where(eq(books.id, id))
    .run();
}

/**
 * Exact title+author lookup (the runner's episode auto-advance). Never
 * throws on ambiguity: same title by different authors are different books.
 */
export function findByTitle(
  tenantSlug: string,
  title: string,
  author: string
): ShelfBook | null {
  initDb();
  const row = db
    .select()
    .from(books)
    .where(
      and(
        eq(books.tenantSlug, tenantSlug),
        eq(books.title, title),
        eq(books.author, author)
      )
    )
    .get();
  return row ? toBook(row) : null;
}

/**
 * `/shortlist <n>`: pull book #n from a scout report onto the shelf and
 * advance it to `shortlisted` (forward only — an already-episode-plan book
 * keeps its stage).
 */
export function shortlistFromReport(
  report: ScoutReport,
  tenantSlug: string,
  rank: number,
  jobId: string | null,
  now: Date = new Date()
): { book: ShelfBook } | { error: string } {
  const b = report.books.find((x) => x.rank === rank);
  if (!b) {
    return {
      error: `no book #${rank} in that scout report (${report.books.length} book${report.books.length === 1 ? "" : "s"} ranked)`,
    };
  }
  shelveBook(b, tenantSlug, jobId, now);
  const book = findByTitle(tenantSlug, b.title, b.author);
  if (!book) return { error: `shelf write failed for "${b.title}"` };
  if (stageIndex(book.stage) < stageIndex("shortlisted")) {
    setStage(book.id, "shortlisted", jobId, now);
    book.stage = "shortlisted";
  }
  return { book };
}

export type NextStep =
  | { kind: "command"; command: string }
  | { kind: "blocked"; reason: string }
  | { kind: "done" };

/**
 * The copyable next-step the dashboard shows. Blocked steps name the rights
 * reason instead of offering a command that would only fail in Telegram.
 */
export function nextStep(
  book: ShelfBook,
  channel: ChannelRights,
  open: readonly string[],
  now: Date = new Date()
): NextStep {
  if (book.stage === "published") return { kind: "done" };
  const next = BOOK_STAGES[stageIndex(book.stage) + 1]!;
  if (next === "shortlisted") {
    return { kind: "command", command: `/stage ${book.id} shortlisted` };
  }
  if (next === "episode_plan") {
    // The real pipeline step when we still know the scout job + rank.
    if (book.jobId && book.scoutRank > 0) {
      return { kind: "command", command: `/episode ${book.jobId} #${book.scoutRank}` };
    }
    return { kind: "command", command: `/stage ${book.id} episode_plan` };
  }
  const decision = readingDecision(book.rights, channel, now);
  if (!decision.allowed) {
    return { kind: "blocked", reason: `${decision.mode.replace("-", " ")} — ${decision.reason}` };
  }
  if (open.length) return { kind: "blocked", reason: notChecked(open) };
  return { kind: "command", command: `/stage ${book.id} ${next}` };
}

/** Every book of one workspace, newest first — the shelf page's raw rows. */
export function shelfBooks(tenantSlug: string): ShelfBook[] {
  initDb();
  return db
    .select()
    .from(books)
    .where(eq(books.tenantSlug, tenantSlug))
    .orderBy(desc(books.updatedAt))
    .all()
    .map(toBook);
}
