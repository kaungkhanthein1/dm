import { createHash, randomUUID } from "node:crypto";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { checkClaims, type ClaimCheck, type PostText } from "../content/claims.js";
import { postSources } from "../content/post-sources.js";
import { db, initDb } from "../db/client.js";
import { books, dossiers, jobs, operatorChecks } from "../db/schema.js";
import { loadTenant } from "../tenants/loader.js";
import { loadReviewList, type ReviewEntry, type ReviewPart } from "./review.js";
import { summaryVersion } from "../book/store.js";

/**
 * The operator's own checks: the only thing that may be called "verified".
 *
 * Rows are added by /check and /uncheck in Telegram and never changed, so
 * every change of mind stays on record. The newest row per item counts.
 * Nothing in dm may write one on the operator's behalf.
 */

export type SubjectKind = "book" | "post";

export interface OperatorCheck {
  result: "ok" | "problem";
  note: string;
  sourceUrl: string | null;
  checkedAt: Date;
}
export type Checks = ReadonlyMap<string, OperatorCheck>;

/** What must be true before a book is recorded. Keys are stored: do not rename. */
export const RIGHTS_ITEMS = [
  { item: "author_death", name: "Author’s death year" },
  { item: "edition", name: "Exact edition" },
  { item: "translator", name: "Translator’s rights" },
  { item: "myanmar", name: "Rights in Myanmar" },
  { item: "listeners", name: "Rights where your listeners live" },
  { item: "burmese_edition", name: "No existing Burmese edition" },
] as const;
export type RightsItem = (typeof RIGHTS_ITEMS)[number]["item"];

/** These answers depend on which edition is read, so a new edition reopens them. */
const DEPENDS_ON_EDITION: readonly string[] = ["translator", "myanmar", "listeners"] satisfies RightsItem[];

let ready = false;
function ensureTables(): void {
  if (ready) return;
  initDb();
  ready = true;
}

const norm = (s: string): string => s.trim().replace(/\s+/g, " ").toLowerCase();
export const bookIdentity = (title: string, author: string): string => `${norm(title)}|${norm(author)}`;

/** Stable address for a title + author, in any script. */
export function bookKey(title: string, author: string): string {
  return createHash("sha256").update(bookIdentity(title, author)).digest("hex").slice(0, 12);
}

/** The checks that count today, by item. */
export function currentChecks(tenantSlug: string, kind: SubjectKind, subjectId: string): Checks {
  ensureTables();
  const rows = db
    .select()
    .from(operatorChecks)
    .where(
      and(
        eq(operatorChecks.tenantSlug, tenantSlug),
        eq(operatorChecks.subjectKind, kind),
        eq(operatorChecks.subjectId, subjectId)
      )
    )
    .orderBy(asc(operatorChecks.checkedAt), sql`rowid`)
    .all();
  const now = new Map<string, OperatorCheck>();
  for (const r of rows) {
    if (kind === "book" && r.item === "edition") for (const d of DEPENDS_ON_EDITION) now.delete(d);
    if (r.result === "undone") now.delete(r.item);
    else now.set(r.item, { result: r.result, note: r.note, sourceUrl: r.sourceUrl, checkedAt: r.checkedAt });
  }
  return now;
}

/** Names of the rights items the operator has not checked and passed. */
export function openRights(checks: Checks): string[] {
  return RIGHTS_ITEMS.filter((r) => checks.get(r.item)?.result !== "ok").map((r) => r.name);
}

export interface ReviewItem extends ReviewEntry {
  /** Number to use with /check: they follow the rights items. */
  n: number;
  /** Stored key. Names the exact draft reviewed, so a new plan or summary starts open. */
  item: string;
  check?: OperatorCheck;
}
export interface Review {
  file: string;
  error: string;
  items: ReviewItem[];
}

/** The operator's own checks for a book's latest episode plan and its finished summary. */
export function reviewOf(tenantSlug: string, key: string, planId: string | null, checks: Checks): Review {
  const { file, error, entries } = loadReviewList(tenantSlug);
  const draft: Record<ReviewPart, string | null> = { script: planId, cover: planId, summary: summaryVersion(tenantSlug, key) };
  const items = entries.filter((e) => draft[e.part]).map((e, i) => {
    const item = `${e.part}:${draft[e.part]}:${e.id}`;
    const check = checks.get(item);
    return { ...e, n: RIGHTS_ITEMS.length + i + 1, item, ...(check ? { check } : {}) };
  });
  return { file, error, items };
}

/** The newest episode plan of a book: the one the Planner shows. */
function latestPlan(tenantSlug: string, key: string): string | null {
  const rows = db
    .select({ id: dossiers.id, raw: dossiers.payloadJson })
    .from(dossiers)
    .innerJoin(jobs, eq(jobs.id, dossiers.jobId))
    .where(and(eq(jobs.tenantSlug, tenantSlug), eq(dossiers.kind, "episode")))
    .orderBy(desc(dossiers.createdAt), sql`dossiers.rowid DESC`)
    .all();
  const plan = rows.find((r) => {
    const book = (JSON.parse(r.raw) as { book?: { title?: string; author?: string } }).book;
    return book?.title && bookKey(book.title, book.author ?? "") === key;
  });
  return plan?.id ?? null;
}

export interface CheckedClaim extends ClaimCheck {
  /** Number to use with /check. Only claims without a source have one. */
  n?: number;
  check?: OperatorCheck;
}

const claimItem = (c: ClaimCheck): string => `${c.kind}:${c.text.toLowerCase()}`;

/** A claim still needs the operator: no source, and not passed by them. */
export const isOpen = (c: CheckedClaim): boolean => c.status === "missing" && c.check?.result !== "ok";

/** A post's numbers and client names, with the operator's checks attached. */
export function postClaims(
  job: Pick<typeof jobs.$inferSelect, "id" | "tenantSlug" | "prompt" | "inputJson" | "outputJson">,
  post: PostText
): CheckedClaim[] {
  const claims = checkClaims(post, loadTenant(job.tenantSlug), postSources(job).map((s) => s.payload), job.prompt);
  const checks = currentChecks(job.tenantSlug, "post", job.id);
  let n = 0;
  return claims.map((c) => {
    if (c.status !== "missing") return c;
    const check = checks.get(claimItem(c));
    return { ...c, n: ++n, ...(check ? { check } : {}) };
  });
}

export interface Subject {
  kind: SubjectKind;
  id: string;
  title: string;
  /** `group` is counted on its own: open script checks never count as rights. */
  items: Array<{ item: string; group: string; label: string; check?: OperatorCheck }>;
  /** Something the operator must fix before the list is complete. */
  warning?: string;
}

/** The book or post an ID names, in this workspace only. */
export function findSubject(tenantSlug: string, id: string): Subject | null {
  ensureTables();
  const job = db
    .select()
    .from(jobs)
    .where(and(eq(jobs.id, id), eq(jobs.tenantSlug, tenantSlug), eq(jobs.type, "create")))
    .get();
  if (job) {
    if (!job.outputJson) return null;
    const post = JSON.parse(job.outputJson) as PostText;
    const claims = postClaims(job, post);
    const hook = post.channels?.[0]?.caption.split("\n")[0]?.trim().slice(0, 100);
    return {
      kind: "post",
      id,
      title: hook ? `Post: “${hook}”` : `Post ${id}`,
      items: claims
        .filter((c) => c.n)
        .map((c) => ({
          item: claimItem(c),
          group: "",
          label: `${c.text}: ${c.sentences.map((s) => `“${s}”`).join(" ")}`,
          ...(c.check ? { check: c.check } : {}),
        })),
    };
  }

  const shelf = db.select().from(books).where(eq(books.tenantSlug, tenantSlug)).all();
  const scouted = db
    .select({ raw: dossiers.payloadJson })
    .from(dossiers)
    .innerJoin(jobs, eq(jobs.id, dossiers.jobId))
    .where(and(eq(jobs.tenantSlug, tenantSlug), eq(dossiers.kind, "scout")))
    .all()
    .flatMap((r) => (JSON.parse(r.raw) as { books?: Array<{ title?: string; author?: string }> }).books ?? []);
  const book =
    shelf.find((b) => b.id === id) ??
    [...shelf, ...scouted].find((b) => b.title && bookKey(b.title, b.author ?? "") === id);
  if (!book?.title) return null;
  const key = bookKey(book.title, book.author ?? "");
  const checks = currentChecks(tenantSlug, "book", key);
  const review = reviewOf(tenantSlug, key, latestPlan(tenantSlug, key), checks);
  return {
    kind: "book",
    id: key,
    title: book.author ? `${book.title}, ${book.author}` : book.title,
    items: [
      ...RIGHTS_ITEMS.map((r) => {
        const check = checks.get(r.item);
        return { item: r.item, group: "Rights", label: r.name, ...(check ? { check } : {}) };
      }),
      ...review.items.map((r) => ({
        item: r.item,
        group: { script: "Script", cover: "Cover", summary: "Summary" }[r.part],
        label: r.text,
        ...(r.check ? { check: r.check } : {}),
      })),
    ],
    ...(review.error ? { warning: `Your own checks are off. Fix ${review.file}: ${review.error}` } : {}),
  };
}

export function recordCheck(
  tenantSlug: string,
  subject: Pick<Subject, "kind" | "id">,
  row: { item: string; result: "ok" | "problem" | "undone"; note: string; sourceUrl?: string | null; checkedBy: string }
): void {
  ensureTables();
  db.insert(operatorChecks)
    .values({
      id: randomUUID(),
      tenantSlug,
      subjectKind: subject.kind,
      subjectId: subject.id,
      item: row.item,
      result: row.result,
      note: row.note,
      sourceUrl: row.sourceUrl ?? null,
      checkedBy: row.checkedBy,
      checkedAt: new Date(),
    })
    .run();
}

export const NOTE_MAX = 1000;

export type ParsedCheck =
  | { kind: "list"; id: string }
  | { kind: "save"; id: string; n: number; result: "ok" | "problem"; note: string; sourceUrl: string | null }
  | { kind: "error"; reason: string };

/** `/check <id>` lists. `/check <id> <n> [ok|problem] <note> [link]` records. */
export function parseCheck(arg: string): ParsedCheck {
  const m = arg.trim().match(/^(\S+)(?:\s+([\s\S]+))?$/);
  if (!m) return { kind: "error", reason: "Send the ID of a book or a post." };
  const id = m[1]!.toLowerCase();
  if (!m[2]) return { kind: "list", id };
  const r = m[2].match(/^(\d{1,3})(?:\s+([\s\S]*))?$/);
  if (!r) return { kind: "error", reason: "After the ID, send the item’s number, then what you found." };
  const n = Number(r[1]);
  let text = (r[2] ?? "").trim();
  const word = text.match(/^(ok|problem)(?:[:,.]\s*|\s+|$)/i);
  // "No Burmese edition found" passes item 6, "no, still in copyright" fails item 3.
  if (!word && /^(?:no|not)\b/i.test(text)) {
    return {
      kind: "error",
      reason: `Not saved: a note that starts with “${text.split(/\s/)[0]}” can mean either. Put ok or problem before it:\n/check ${id} ${n} ok ${text}\n/check ${id} ${n} problem ${text}`,
    };
  }
  if (word) text = text.slice(word[0].length).trim();
  const link = text.match(/https?:\/\/\S+/i)?.[0].replace(/[.,;)]+$/, "") ?? null;
  if (link && !URL.canParse(link)) return { kind: "error", reason: `Not saved: ${link} is not a working link.` };
  const note = (link ? text.replace(link, " ") : text).replace(/\s+/g, " ").replace(/ [.,;)]+$/, "").trim();
  if (!/[\p{L}\d]/u.test(note)) return { kind: "error", reason: "Not saved: add a few words on what you found." };
  if (note.length > NOTE_MAX) return { kind: "error", reason: `Not saved: keep the note under ${NOTE_MAX} characters.` };
  return { kind: "save", id, n, result: word?.[1]?.toLowerCase() === "problem" ? "problem" : "ok", note, sourceUrl: link };
}

const STATE = { ok: "✅", problem: "❌" } as const;

/** The numbered list /check replies with. */
export function subjectText(s: Subject): string {
  if (!s.items.length) return `${s.title}\n\nNo number or client name here is without a source. Read the rest yourself.`;
  const clip = (t: string): string => (t.length > 400 ? `${t.slice(0, 399)}…` : t);
  return [
    s.title,
    "",
    ...s.items.map(
      (i, k) =>
        `${i.group && i.group !== s.items[k - 1]?.group ? `${k ? "\n" : ""}${i.group}\n` : ""}${k + 1}. ${i.check ? STATE[i.check.result] : "▫️"} ${clip(i.label)}${i.check ? `\n   You: ${clip(i.check.note)}${i.check.sourceUrl ? ` ${i.check.sourceUrl}` : ""}` : ""}`
    ),
    "",
    ...(s.warning ? [`⚠️ ${s.warning}`, ""] : []),
    `Checked one? /check ${s.id} <number> <what you found> <link>`,
    `Found a problem? /check ${s.id} <number> problem <what is wrong>`,
  ].join("\n");
}

/** /check, start to finish. Returns the reply. */
export function runCheck(tenantSlug: string, arg: string, checkedBy: string): string {
  const p = parseCheck(arg);
  if (p.kind === "error") return `⚠️ ${p.reason}`;
  const s = findSubject(tenantSlug, p.id);
  if (!s) return `No book or post "${p.id}" in workspace "${tenantSlug}". The ID is on its dashboard page.`;
  if (p.kind === "list") return subjectText(s);
  const target = s.items[p.n - 1];
  if (!target) return `⚠️ Not saved: there is no item ${p.n}.\n\n${subjectText(s)}`;
  const before = openCount(s, target.group);
  recordCheck(tenantSlug, s, { item: target.item, result: p.result, note: p.note, sourceUrl: p.sourceUrl, checkedBy });
  const after = findSubject(tenantSlug, s.id)!;
  const reopened = s.items.filter((i) => i.check && !after.items.find((a) => a.item === i.item)?.check);
  return [
    `${STATE[p.result]} Saved as ${p.result === "ok" ? "verified by you" : "a problem"} · ${s.title}`,
    `${p.n}. ${target.label}`,
    `Note: ${p.note}`,
    `Link: ${p.sourceUrl ?? "none"}`,
    ...(reopened.length ? [`Check again, because the edition changed: ${reopened.map((i) => i.label).join(", ")}`] : []),
    stillOpen(after, target.group, before),
    `Wrong item? /uncheck ${s.id} ${p.n}`,
  ].join("\n");
}

const inGroup = (s: Subject, group: string) => s.items.filter((i) => i.group === group);
const openCount = (s: Subject, group: string): number => inGroup(s, group).filter((i) => i.check?.result !== "ok").length;
const stillOpen = (s: Subject, group: string, before?: number): string => {
  const open = openCount(s, group);
  return `${group ? `${group}: ` : ""}${open} of ${inGroup(s, group).length} still open${before === undefined || before === open ? "" : ` (was ${before})`}.`;
};

/** /uncheck, start to finish. Returns the reply. */
export function runUncheck(tenantSlug: string, arg: string, checkedBy: string): string {
  const m = arg.trim().match(/^(\S+)\s+(\d{1,3})$/);
  if (!m) return "Usage: /uncheck <id> <number>";
  const s = findSubject(tenantSlug, m[1]!.toLowerCase());
  if (!s) return `No book or post "${m[1]}" in workspace "${tenantSlug}".`;
  const target = s.items[Number(m[2]) - 1];
  if (!target?.check) return `⚠️ Nothing to take back: item ${m[2]} has no check.\n\n${subjectText(s)}`;
  recordCheck(tenantSlug, s, { item: target.item, result: "undone", note: "Taken back", checkedBy });
  const after = findSubject(tenantSlug, s.id)!;
  const reopened = s.items.filter((i) => i !== target && i.check && !after.items.find((a) => a.item === i.item)?.check);
  return [
    `↩️ Taken back · ${s.title}`,
    `${m[2]}. ${target.label}`,
    ...(reopened.length ? [`Check again, because the edition changed: ${reopened.map((i) => i.label).join(", ")}`] : []),
    stillOpen(after, target.group),
  ].join("\n");
}
