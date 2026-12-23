import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { loadTenant } from "../tenants/loader.js";

/**
 * Tier A intelligence config: `tenants/<slug>/intelligence.yaml`.
 *
 * Optional by design — a tenant without the file simply has no monitoring,
 * so the file is the only thing that decides whether Tier A runs for it.
 */

const competitorSchema = z.object({
  name: z.string().min(1),
  url: z.string().url(),
});

export const intelligenceSchema = z.object({
  enabled: z.boolean().default(true),
  site: z.string().url(),
  competitors: z.array(competitorSchema).default([]),
  rankKeywords: z.array(z.string().min(1)).default([]),
  /**
   * Burmese keyword set (amendment: Burmese + English tracked separately so
   * a mixed-language tenant keeps both histories). Same rules as above.
   */
  rankKeywordsMy: z.array(z.string().min(1)).default([]),
  digest: z
    .object({
      enabled: z.boolean().default(false),
      topic: z.string().min(10),
    })
    .default({ enabled: false, topic: "" }),
  schedule: z
    .object({
      competitorsHours: z.number().int().positive().default(24),
      ranksHours: z.number().int().positive().default(24),
      digestHours: z.number().int().positive().default(24),
    })
    .default({ competitorsHours: 24, ranksHours: 24, digestHours: 24 }),
});

export type Intelligence = z.infer<typeof intelligenceSchema>;

export const INTEL_FILE = "intelligence.yaml";

/** Load + validate, or null when the tenant has no file / is disabled. */
export function loadIntelligence(slug: string): Intelligence | null {
  const path = join(resolve("tenants"), slug, INTEL_FILE);
  if (!existsSync(path)) return null;

  const raw = parse(readFileSync(path, "utf8"));
  const parsed = intelligenceSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join(".")}: ${i.message}`)
      .join("\n");
    throw new Error(`Invalid ${slug}/${INTEL_FILE}:\n${issues}`);
  }
  if (!parsed.data.enabled) return null;

  const cfg = parsed.data;

  // No explicit keywords → fall back to the tenant's own primary keywords.
  if (!cfg.rankKeywords.length) {
    cfg.rankKeywords = [...loadTenant(slug).seoAeo.primaryKeywords];
  }
  return cfg;
}

/** Both tracked sets, English first — Burmese rows keep their own history. */
export function trackedKeywords(cfg: Intelligence): string[] {
  return [...cfg.rankKeywords, ...cfg.rankKeywordsMy];
}

export type IntelKind = "competitors" | "ranks" | "digest";

export const INTEL_KINDS: IntelKind[] = ["competitors", "ranks", "digest"];

/** Hours between runs for one task kind. */
export function intervalHours(cfg: Intelligence, kind: IntelKind): number {
  switch (kind) {
    case "competitors":
      return cfg.schedule.competitorsHours;
    case "ranks":
      return cfg.schedule.ranksHours;
    case "digest":
      return cfg.schedule.digestHours;
  }
}

export const HOURS_MS = 3_600_000;

/**
 * Is a task due? Uses the last run's start time, so a task that ran but
 * failed still waits its full interval (no error loops), and a process
 * restart resumes the same cadence instead of re-running on every boot.
 */
export function isDue(lastStartedAt: number | null, kind: IntelKind, cfg: Intelligence, now = Date.now()): boolean {
  if (lastStartedAt === null) return true;
  return now - lastStartedAt >= intervalHours(cfg, kind) * HOURS_MS;
}

/**
 * Failure alerts must not spam: notify when a task starts failing (ok →
 * error), stay quiet while it keeps failing, notify again if it recovers
 * and fails later. Pure so the transition rule is testable.
 */
export function shouldNotifyFailure(prev: "ok" | "error" | null, cur: "ok" | "error"): boolean {
  if (cur !== "error") return false;
  return prev === null || prev === "ok";
}
