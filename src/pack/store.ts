/**
 * Packs: one idea, finished and ready to present (docs/CONCEPT.md). A Pack is
 * one Markdown file in OUTPUT_ROOT/<workspace>/packs/<id>.md:
 *
 *   ---
 *   title: ...
 *   line: curiosity        # a line id from the workspace's work.yaml
 *   note: optional, shown above the script
 *   book: "3605364da48e"   # optional, the book's ID, to list it on that book's page
 *   show: my-book          # optional, the show it is a script for (src/show/store.ts)
 *   part: 1                # with show: which part
 *   original:              # with show: for each scene, in order, the passages it retells
 *     - [{ chapter: 1, from: first words, to: last words }]
 *   ---
 *   ### Part one           # the script, part by part
 *   ---
 *   ## Sources             # everything behind it
 *
 * Files, not a table: a Pack is written once and read. A file that cannot be
 * read is listed with the reason, never skipped.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { OUTPUT_ROOT } from "../render/renderer.js";

const headSchema = z.object({
  title: z.string().min(1),
  line: z.string().min(1),
  note: z.string().default(""),
  book: z.string().default(""),
  show: z.string().default(""),
  part: z.number().int().positive().optional(),
  original: z
    .array(z.array(z.strictObject({ chapter: z.number().int().positive(), from: z.string().min(1), to: z.string().min(1) })))
    .optional(),
});

export interface Pack extends z.infer<typeof headSchema> {
  id: string;
  parts: Array<{ title: string; text: string }>;
  /** Sources, titles and notes, as Markdown. */
  behind: string;
}
export type PackEntry = { id: string; pack: Pack } | { id: string; error: string };

const ID = /^[a-z0-9-]+$/;
const dirOf = (tenantSlug: string): string => join(OUTPUT_ROOT, tenantSlug, "packs");

export const packPath = (tenantSlug: string, id: string): string => join(dirOf(tenantSlug), `${id}.md`);

/** A text's paragraphs, the unit the page shows and the presenter edits. */
export const blocksOf = (text: string): string[] => text.split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);

export function parsePack(id: string, raw: string): Pack {
  const m = raw.replace(/\r\n/g, "\n").match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!m) throw new Error("the file does not start with a --- block holding title and line");
  const head = headSchema.safeParse(parse(m[1]!));
  if (!head.success) {
    throw new Error(head.error.issues.map((i) => `${i.path.join(".") || "header"}: ${i.message}`).join("; "));
  }
  const [script = "", ...rest] = m[2]!.split(/\n---\n/);
  const parts = script
    .split(/^### /m)
    .slice(1)
    .map((p) => {
      const end = p.indexOf("\n");
      return end < 0 ? { title: p.trim(), text: "" } : { title: p.slice(0, end).trim(), text: p.slice(end).trim() };
    });
  if (!parts.length) throw new Error("the script has no part. Start each one with ###");
  return { ...head.data, id, parts, behind: rest.join("\n\n").trim() };
}

function readEntry(tenantSlug: string, id: string): PackEntry {
  try {
    return { id, pack: parsePack(id, readFileSync(packPath(tenantSlug, id), "utf8")) };
  } catch (err) {
    return { id, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Newest first, by the number in the file name. */
export function listPacks(tenantSlug: string): PackEntry[] {
  const dir = dirOf(tenantSlug);
  if (!tenantSlug || !existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .map((f) => f.slice(0, -3))
    .sort()
    .reverse()
    .map((id) => (ID.test(id) ? readEntry(tenantSlug, id) : { id, error: "use only a-z, 0-9 and - in the file name" }));
}

/** Null = no such Pack in this workspace. */
export function findPack(tenantSlug: string, id: string): PackEntry | null {
  return ID.test(id) && existsSync(packPath(tenantSlug, id)) ? readEntry(tenantSlug, id) : null;
}
