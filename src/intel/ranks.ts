import { randomUUID } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "../db/client.js";
import { rankChecks } from "../db/schema.js";
import { webSearch, type SearchHit } from "../research/search.js";
import { trackedKeywords, type Intelligence } from "./config.js";

/**
 * Rank tracking: for each money keyword, where does Co-define's own site
 * appear in the live results? Search providers don't return a rank field, so
 * position is the 1-based index of the first hit that belongs to our domain.
 */

export interface RankDeps {
  search?: (query: string, count: number) => Promise<SearchHit[]>;
}

export interface RankOutcome {
  keyword: string;
  position: number | null;
  previous: number | null;
  /** Previous position minus current: positive = moved up. Null = no move. */
  delta: number | null;
  entered: boolean;
  left: boolean;
  /** Who currently ranks — the top results, for "who's above us". */
  top: Array<{ title: string; url: string }>;
}

/** Domain of a URL, lowercased, without the `www.` noise. */
export function domainOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** 1-based rank of our site in an ordered result list, or null if absent. */
export function positionOf(hits: SearchHit[], siteUrl: string): number | null {
  const site = domainOf(siteUrl);
  if (!site) return null;
  for (let i = 0; i < hits.length; i += 1) {
    const host = domainOf(hits[i]!.url);
    if (host === site || host.endsWith(`.${site}`)) return i + 1;
  }
  return null;
}

function latestCheck(tenantSlug: string, keyword: string) {
  return db
    .select()
    .from(rankChecks)
    .where(
      and(eq(rankChecks.tenantSlug, tenantSlug), eq(rankChecks.keyword, keyword))
    )
    // Same-millisecond checks must not be read back in the wrong order —
    // see latestSnapshot in competitors.ts.
    .orderBy(desc(rankChecks.createdAt), sql`rowid DESC`)
    .limit(1)
    .get();
}

function saveCheck(row: {
  tenantSlug: string;
  keyword: string;
  position: number | null;
  results: Array<{ title: string; url: string }>;
}): void {
  db.insert(rankChecks)
    .values({
      id: randomUUID().slice(0, 8),
      tenantSlug: row.tenantSlug,
      keyword: row.keyword,
      position: row.position,
      resultsJson: JSON.stringify(row.results.slice(0, 10)),
      createdAt: new Date(),
    })
    .run();
}

/** Compare the current position with the previous one — pure, so it's testable. */
export function movement(
  previous: number | null,
  current: number | null
): Pick<RankOutcome, "delta" | "entered" | "left"> {
  if (previous === null && current === null) return { delta: null, entered: false, left: false };
  if (previous === null) return { delta: null, entered: true, left: false };
  if (current === null) return { delta: null, entered: false, left: true };
  const delta = previous - current;
  return { delta: delta === 0 ? null : delta, entered: false, left: false };
}

/**
 * One pass over the tracked keywords. Every check is stored — history is the
 * point — but only a real movement is worth a Telegram message, and that
 * decision stays with the caller.
 */
export async function trackRanks(
  tenantSlug: string,
  cfg: Intelligence,
  deps: RankDeps = {}
): Promise<RankOutcome[]> {
  const search = deps.search ?? webSearch;
  const outcomes: RankOutcome[] = [];

  for (const keyword of trackedKeywords(cfg)) {
    const hits = await search(keyword, 10);
    const position = positionOf(hits, cfg.site);
    const prev = latestCheck(tenantSlug, keyword);
    const previous = prev?.position ?? null;
    // With no earlier check we know nothing, so a first sighting must not be
    // reported as "entered the top 10" — that would fire on day one.
    const { delta, entered, left } = prev
      ? movement(previous, position)
      : { delta: null, entered: false, left: false };

    saveCheck({
      tenantSlug,
      keyword,
      position,
      results: hits.map((h) => ({ title: h.title, url: h.url })),
    });

    outcomes.push({
      keyword,
      position,
      previous,
      delta,
      entered,
      left,
      top: hits.slice(0, 5).map((h) => ({ title: h.title, url: h.url })),
    });
  }

  return outcomes;
}

/** Has this keyword ever moved since we started tracking it? */
export function hasMovement(outcomes: RankOutcome[]): boolean {
  return outcomes.some((o) => o.delta !== null || o.entered || o.left);
}
