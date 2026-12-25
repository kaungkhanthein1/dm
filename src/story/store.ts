/**
 * Client stories: one real project each, told so that the next client gets in
 * touch. A story is OUTPUT_ROOT/<workspace>/stories/<id>/story.yaml with its
 * pictures beside it and one post per platform in posts/ (see posts.ts).
 * home.yaml holds the goal of the whole tab.
 *
 * A story with `of` is one more set of posts about that project: its own idea, for
 * the platforms in `for`. It has no questions; the project's permission covers it.
 *
 * What the operator answered, approved, asked for or posted is one line each in
 * stories/log.jsonl, only ever added to. An approval holds the fingerprint of
 * what was read, so a changed text must be read again. Enquiries are people, so
 * they sit in their own file and can be removed for good.
 */
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { OUTPUT_ROOT } from "../render/renderer.js";
import { printOf } from "../show/store.js";
import { loadTenant } from "../tenants/loader.js";
import { readPosts, type Post } from "./posts.js";

const text = z.string().trim().min(1);
const picture = z.strictObject({ file: z.string().regex(/^[a-z0-9-]+\.(png|jpg)$/, "use a png or jpg beside story.yaml"), alt: text, note: z.string().default("") });
const piece = z.strictObject({ text, picture: picture.optional() }).optional();

/** What a story becomes besides its posts, in the order they are used. */
export const PIECES = ["website", "offer", "demo"] as const;
export type PieceId = (typeof PIECES)[number];
/** Everything it becomes, posts first. */
export const becomes = (ws: string, s: Pick<Story, "of" | "for">): string[] => {
  const all = loadTenant(ws).platforms.map((p) => p.id);
  return s.of ? all.filter((id) => s.for.includes(id)) : [...all, ...PIECES];
};
export const contentOf = (s: Story, id: string): Post | Story[PieceId] => (Object.hasOwn(s.posts, id) ? s.posts[id] : PIECES.find((p) => p === id) ? s[id as PieceId] : undefined);

/** A real day of the calendar, written 2027-01-05. */
export const isDay = (s: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toJSON()?.slice(0, 10) === s;

const storySchema = z
  .strictObject({
    title: text,
    line: text,
    /** Which companies it speaks to. */
    who: text,
    rank: z.number().default(99),
    picture: picture.optional(),
    /** The project this set of posts is about, and where it is posted. */
    of: z.string().optional(),
    for: z.array(z.string()).default([]),
    /** Why the team suggests it. */
    why: z.string().default(""),
    /** The day the team suggests. The operator's own choice is in the log. */
    day: z.string().refine(isDay, "use a real day, like \"2027-01-05\"").optional(),
    /** What is missing besides answers, such as screenshots. */
    needs: z.string().default(""),
    questions: z
      .array(
        z.strictObject({
          id: z.string().regex(/^[a-z0-9-]+$/),
          ask: text,
          why: z.string().default(""),
          /** A yes or no. Nothing in the story can be approved before the yes. */
          permission: z.boolean().default(false),
        })
      )
      .default([]),
    /** When the answers were last written into the story. Later answers still wait. */
    used: z.string().datetime().optional(),
    can: z.array(text).default([]),
    cannot: z.array(text).default([]),
    website: piece,
    offer: piece,
    demo: piece,
  })
  .refine((s) => new Set(s.questions.map((q) => q.id)).size === s.questions.length, "two questions have the same id")
  .refine((s) => !s.of || (s.for.length > 0 && !s.questions.length), "a set of posts needs `for`, and its questions belong in the project");
export type Story = z.infer<typeof storySchema> & {
  id: string;
  posts: Record<string, Post>;
  /** Whose answer says it may be shown: its own project, or the one it is about. */
  gate: { id: string; ask: string[] };
};
export type StoryEntry = { id: string; story: Story } | { id: string; error: string };

const homeSchema = z.strictObject({ goal: text, headline: text, first: z.array(z.strictObject({ title: text, text })).default([]) });
export type StoryHome = z.infer<typeof homeSchema>;

const ID = /^[a-z0-9-]+$/;
const dirOf = (ws: string): string => join(OUTPUT_ROOT, ws, "stories");

function checked<T extends z.ZodTypeAny>(schema: T, raw: string): z.output<T> {
  const r = schema.safeParse(parse(raw));
  if (!r.success) throw new Error(r.error.issues.map((i) => `${i.path.join(".") || "file"}: ${i.message}`).join("; "));
  return r.data;
}

export function listStories(ws: string): StoryEntry[] {
  const dir = dirOf(ws);
  if (!ws || !existsSync(dir)) return [];
  const asks = (s: z.infer<typeof storySchema>): string[] => s.questions.filter((q) => q.permission).map((q) => q.id);
  const entries = readdirSync(dir)
    .filter((id) => statSync(join(dir, id)).isDirectory())
    .sort()
    .map((id): StoryEntry => {
      try {
        if (!ID.test(id)) throw new Error("use only a-z, 0-9 and - in the folder name");
        let story: z.infer<typeof storySchema>;
        try {
          story = checked(storySchema, readFileSync(join(dir, id, "story.yaml"), "utf8"));
        } catch (err) {
          throw new Error(`story.yaml: ${err instanceof Error ? err.message : String(err)}`);
        }
        const strange = story.for.find((x) => !loadTenant(ws).platforms.some((p) => p.id === x));
        if (strange) throw new Error(`story.yaml: for: platforms.yaml has no platform "${strange}"`);
        return { id, story: { ...story, id, posts: readPosts(ws, id), gate: { id, ask: asks(story) } } };
      } catch (err) {
        return { id, error: err instanceof Error ? err.message : String(err) };
      }
    })
    .sort((a, b) => ("story" in a ? a.story.rank : 999) - ("story" in b ? b.story.rank : 999));
  // A set of posts is held by its project's permission. Without the project, nothing guards it.
  return entries.map((e): StoryEntry => {
    if (!("story" in e) || !e.story.of) return e;
    const project = entries.find((x) => x.id === e.story.of);
    if (!project || !("story" in project) || project.story.of) return { id: e.id, error: `story.yaml: of: there is no readable project "${e.story.of}"` };
    return { id: e.id, story: { ...e.story, gate: project.story.gate } };
  });
}

export function storyHome(ws: string): StoryHome {
  try {
    return checked(homeSchema, readFileSync(join(dirOf(ws), "home.yaml"), "utf8"));
  } catch (err) {
    throw new Error(`stories/home.yaml cannot be read. ${err instanceof Error ? err.message : String(err)}`);
  }
}

// ── What the operator did ────────────────────────────────────────────────
const entrySchema = z.object({
  at: z.string(),
  story: z.string(),
  action: z.enum(["answer", "approve", "change", "posted", "day", "aside", "back"]),
  /** The question for an answer, "plan" for a day or setting it aside, otherwise the piece. */
  on: z.string(),
  note: z.string().default(""),
  print: z.string().default(""),
});
export type LogEntry = z.infer<typeof entrySchema>;

const enquirySchema = z.object({ id: z.string(), at: z.string(), who: z.string(), wants: z.string(), story: z.string(), state: z.enum(["new", "talking", "won", "lost"]) });
export type Enquiry = z.infer<typeof enquirySchema>;
export const ENQUIRY_STATES = enquirySchema.shape.state.options;

/** Oldest first. A damaged line throws: a lost answer must be seen, not skipped. */
function readLines<T extends z.ZodTypeAny>(ws: string, file: string, schema: T): Array<z.output<T>> {
  const path = join(dirOf(ws), file);
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .flatMap((line, i) => {
      if (!line.trim()) return [];
      try {
        return [schema.parse(JSON.parse(line)) as z.output<T>];
      } catch {
        throw new Error(`Line ${i + 1} of stories/${file} cannot be read. Correct that line; the others are safe.`);
      }
    });
}

export const readLog = (ws: string): LogEntry[] => readLines(ws, "log.jsonl", entrySchema);
export const readEnquiries = (ws: string): Enquiry[] => readLines(ws, "enquiries.jsonl", enquirySchema);

export function addLog(ws: string, entries: Array<Omit<LogEntry, "at">>): void {
  if (!entries.length) return;
  mkdirSync(dirOf(ws), { recursive: true });
  const at = new Date().toISOString();
  appendFileSync(join(dirOf(ws), "log.jsonl"), entries.map((e) => `${JSON.stringify({ at, ...e })}\n`).join(""));
}

/** Written beside the old file, then swapped in, so a crash never leaves half a list. */
function writeEnquiries(ws: string, all: Enquiry[]): void {
  mkdirSync(dirOf(ws), { recursive: true });
  const path = join(dirOf(ws), "enquiries.jsonl");
  writeFileSync(`${path}.new`, all.map((e) => `${JSON.stringify(e)}\n`).join(""), { mode: 0o600 });
  renameSync(`${path}.new`, path);
}

export function addEnquiry(ws: string, e: Pick<Enquiry, "who" | "wants" | "story">): void {
  writeEnquiries(ws, [...readEnquiries(ws), { id: randomBytes(6).toString("hex"), at: new Date().toISOString(), ...e, state: "new" }]);
}

/** state null = remove it for good. False = there is no such enquiry. */
export function setEnquiry(ws: string, id: string, state: Enquiry["state"] | null): boolean {
  const all = readEnquiries(ws);
  if (!all.some((e) => e.id === id)) return false;
  writeEnquiries(ws, all.flatMap((e) => (e.id !== id ? [e] : state ? [{ ...e, state }] : [])));
  return true;
}

// ── Where a story stands ─────────────────────────────────────────────────
export const answerTo = (log: LogEntry[], story: string, question: string): LogEntry | undefined =>
  log.filter((e) => e.story === story && e.action === "answer" && e.on === question).at(-1);

/** no = the operator said no, open = not answered, yes = allowed or never asked. */
export function permission(s: Story, log: LogEntry[]): "yes" | "no" | "open" {
  const answers = s.gate.ask.map((q) => answerTo(log, s.gate.id, q)?.note);
  return answers.includes("no") ? "no" : answers.some((a) => a !== "yes") ? "open" : "yes";
}

/** Where the operator put it in the plan. Until then, the team's day is only a suggestion. */
export function planOf(s: Story, log: LogEntry[]): { day: string; chosen: boolean; aside: boolean } {
  const mine = log.filter((e) => e.story === s.id && e.on === "plan");
  const day = mine.filter((e) => e.action === "day").at(-1)?.note;
  return { day: day ?? s.day ?? "", chosen: day !== undefined, aside: mine.filter((e) => e.action !== "day").at(-1)?.action === "aside" };
}

/** Answers given after the story was last written. A plain yes to a permission changes no text. */
export const newAnswers = (s: Story, log: LogEntry[]): LogEntry[] =>
  s.questions.flatMap((q) => {
    const a = q.permission ? undefined : answerTo(log, s.id, q.id);
    return a && (!s.used || Date.parse(a.at) > Date.parse(s.used)) ? [a] : [];
  });

export type PieceState =
  | { is: "none" }
  | { is: "yours"; print: string; after?: LogEntry }
  | { is: "approved" | "asked"; print: string; by: LogEntry; posted?: LogEntry };

export function pieceState(s: Story, log: LogEntry[], id: string): PieceState {
  const content = contentOf(s, id);
  if (!content) return { is: "none" };
  const print = printOf(content);
  const mine = log.filter((e) => e.story === s.id && e.on === id);
  const last = mine.filter((e) => e.action === "approve" || e.action === "change").at(-1);
  if (!last) return { is: "yours", print };
  if (last.print !== print) return { is: "yours", print, after: last };
  return { is: last.action === "approve" ? "approved" : "asked", print, by: last, posted: mine.filter((e) => e.action === "posted" && e.print === print).at(-1) };
}
