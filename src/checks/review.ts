import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parse } from "yaml";
import { z } from "zod";

/**
 * The operator's own list of script, cover and book summary checks, one file per channel
 * workspace: tenants/<slug>/review-checks.yaml.
 *
 * It is read on every call, never cached, so an edit works without a
 * restart. A broken file is reported where the list would show; it never
 * hides the rights checks, which live in code because they gate recording.
 */
const entry = z
  .object({
    id: z.string().regex(/^[a-z0-9_-]{1,40}$/, "use small letters, digits, _ and - only"),
    check: z.string().trim().min(3).max(200),
    how: z.string().trim().max(400).default(""),
  })
  .strict();

const listSchema = z
  .object({
    script: z.array(entry).max(30).nullish().transform((v) => v ?? []),
    cover: z.array(entry).max(30).nullish().transform((v) => v ?? []),
    summary: z.array(entry).max(30).nullish().transform((v) => v ?? []),
  })
  .strict()
  .superRefine((v, ctx) => {
    for (const part of ["script", "cover", "summary"] as const) {
      v[part].forEach((e, i) => {
        if (v[part].findIndex((x) => x.id === e.id) !== i) {
          ctx.addIssue({ code: "custom", path: [part, i, "id"], message: `"${e.id}" is used twice` });
        }
      });
    }
  });

export type ReviewPart = "script" | "cover" | "summary";
export interface ReviewEntry {
  part: ReviewPart;
  id: string;
  /** The file's "check" line. */
  text: string;
  how: string;
}
export interface ReviewList {
  /** Path to edit, relative to the project. */
  file: string;
  entries: ReviewEntry[];
  /** Why the file could not be used, in plain words. Empty when it is fine. */
  error: string;
}

let root = "tenants";
/** Test seam: read the lists from another folder. */
export function setReviewRoot(dir = "tenants"): void {
  root = dir;
}

export function loadReviewList(tenantSlug: string): ReviewList {
  const file = `tenants/${tenantSlug}/review-checks.yaml`;
  const path = resolve(join(root, tenantSlug, "review-checks.yaml"));
  if (!existsSync(path)) return { file, entries: [], error: "" };
  try {
    const parsed = listSchema.safeParse(parse(readFileSync(path, "utf8")) ?? {});
    if (!parsed.success) {
      const why = parsed.error.issues
        .slice(0, 3)
        .map((i) => {
          const [part, n, field] = i.path;
          const where = typeof n === "number" ? `${String(part)} check ${n + 1}${field ? `, ${String(field)}` : ""}` : String(part ?? "");
          return `${where ? `${where}: ` : ""}${i.message}`;
        })
        .join("; ");
      return { file, entries: [], error: why };
    }
    const of = (part: ReviewPart): ReviewEntry[] => parsed.data[part].map((e) => ({ part, id: e.id, text: e.check, how: e.how }));
    return { file, entries: [...of("script"), ...of("cover"), ...of("summary")], error: "" };
  } catch (err) {
    return { file, entries: [], error: (err instanceof Error ? err.message : String(err)).split("\n")[0]! };
  }
}
