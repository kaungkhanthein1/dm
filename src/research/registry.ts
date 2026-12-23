import { and, eq } from "drizzle-orm";
import { db } from "../db/client.js";
import { sourceRegistry } from "../db/schema.js";
import { loadTenant } from "../tenants/loader.js";
import type { SourcePolicy } from "../tenants/schemas.js";

/**
 * Source registry — deterministic authority scoring for cited domains.
 *
 * AGENT.md rule 3: scores are pure functions of policy + facts, never
 * LLM-assigned. The LLM never sees or sets these numbers.
 */

export type TierName = string;

export interface ScoreInput {
  domain: string;
  /** -1 = not in any policy tier. */
  tierIndex: number;
  trusted: boolean;
  blocked: boolean;
  /** Age of the newest cited page in days; null when unknown. */
  ageDays: number | null;
  maxAgeDays: number;
  timesUsed: number;
}

/** Where a domain sits in the policy's ordered tiers (-1 = unlisted). */
export function tierIndex(domain: string, policy: SourcePolicy): number {
  const host = domain.toLowerCase();
  const matches = (d: string): boolean => {
    const needle = d.toLowerCase().replace(/^www\./, "");
    return host === needle || host.endsWith(`.${needle}`);
  };
  for (let i = 0; i < policy.tiers.length; i += 1) {
    if (policy.tiers[i]!.domains.some(matches)) return i;
  }
  return -1;
}

export function isBlocked(domain: string, policy: SourcePolicy): boolean {
  const host = domain.toLowerCase();
  return policy.blocked.some((d) => {
    const needle = d.toLowerCase().replace(/^www\./, "");
    return host === needle || host.endsWith(`.${needle}`);
  });
}

export function isTrusted(domain: string, policy: SourcePolicy): boolean {
  const host = domain.toLowerCase();
  return policy.trusted.some((d) => {
    const needle = d.toLowerCase().replace(/^www\./, "");
    return host === needle || host.endsWith(`.${needle}`);
  });
}

/**
 * Authority score 0–100. Formula (fixed, documented, testable):
 *   base by tier:  primary 60 · secondary 40 · listed-later 30 · unlisted 25
 *   +20 on the trusted list · +10 for gov/edu hosts
 *   −15 when older than the freshness window
 *   +1 per prior citation, capped at +10
 *   blocked domains score 0 — never used as evidence.
 */
export function scoreSource(input: ScoreInput): number {
  if (input.blocked) return 0;
  let score =
    input.tierIndex === 0 ? 60 : input.tierIndex === 1 ? 40 : input.tierIndex >= 2 ? 30 : 25;
  if (input.trusted) score += 20;
  if (/(^|\.)gov\.|(^|\.)edu\./.test(`${input.domain}.`)) score += 10;
  if (input.ageDays !== null && input.ageDays > input.maxAgeDays) score -= 15;
  score += Math.min(input.timesUsed, 10);
  return Math.max(0, Math.min(100, score));
}

/** One-line, deterministic "why this source is trusted" (or not). */
export function whyTrusted(input: ScoreInput, policy: SourcePolicy): string {
  if (input.blocked) return "blocked by this workspace's source policy";
  const parts: string[] = [];
  if (input.tierIndex === 0) parts.push("primary source (first-party tier)");
  else if (input.tierIndex === 1) parts.push("reputable secondary tier");
  else if (input.tierIndex >= 2) {
    const name = policy.tiers[input.tierIndex]?.name ?? `tier ${input.tierIndex}`;
    parts.push(`listed in policy tier "${name}"`);
  } else parts.push("not in the policy tiers — corroborate before citing");
  if (input.trusted) parts.push("on the trusted list");
  if (input.timesUsed >= 2) parts.push(`cited in ${input.timesUsed} briefs`);
  if (input.ageDays !== null && input.ageDays > input.maxAgeDays) {
    parts.push("outside the freshness window");
  }
  return parts.join(" · ");
}

export function domainOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

export interface Reference {
  rank: number;
  url: string;
  title: string;
  domain: string;
  tier: TierName;
  authorityScore: number;
  why: string;
}

function scoreInputFor(
  domain: string,
  policy: SourcePolicy,
  timesUsed: number,
  ageDays: number | null
): ScoreInput {
  return {
    domain,
    tierIndex: tierIndex(domain, policy),
    trusted: isTrusted(domain, policy),
    blocked: isBlocked(domain, policy),
    ageDays,
    maxAgeDays: policy.freshness.maxAgeDays,
    timesUsed,
  };
}

/** Record that a domain was seen (fetch) and/or cited (brief built). */
export function touchSource(
  tenantSlug: string,
  domain: string,
  opts: { cited?: boolean; ageDays?: number | null } = {}
): void {
  const policy = loadTenant(tenantSlug).sources;
  const now = new Date();
  const existing = db
    .select()
    .from(sourceRegistry)
    .where(
      and(eq(sourceRegistry.tenantSlug, tenantSlug), eq(sourceRegistry.domain, domain))
    )
    .get();
  const timesUsed = (existing?.timesUsed ?? 0) + (opts.cited ? 1 : 0);
  const input = scoreInputFor(domain, policy, timesUsed, opts.ageDays ?? null);
  const tier =
    input.tierIndex < 0 ? "unlisted" : (policy.tiers[input.tierIndex]?.name ?? "unlisted");
  const score = scoreSource(input);

  if (!existing) {
    db.insert(sourceRegistry)
      .values({
        tenantSlug,
        domain,
        tier,
        authorityScore: score,
        firstSeen: now,
        lastSeen: now,
        timesUsed,
      })
      .run();
    return;
  }
  db.update(sourceRegistry)
    .set({ tier, authorityScore: score, lastSeen: now, timesUsed })
    .where(
      and(eq(sourceRegistry.tenantSlug, tenantSlug), eq(sourceRegistry.domain, domain))
    )
    .run();
}

/**
 * Ranked "Top references" for a brief: every cited URL, ordered by the
 * domain's deterministic authority score (ties → URL order).
 */
export function rankReferences(
  tenantSlug: string,
  cited: Array<{ url: string; title?: string }>
): Reference[] {
  const tenant = loadTenant(tenantSlug);
  const policy = tenant.sources;
  const seen = new Set<string>();
  const refs: Reference[] = [];
  for (const c of cited) {
    const domain = domainOf(c.url);
    if (!domain || seen.has(c.url)) continue;
    seen.add(c.url);
    const row = db
      .select()
      .from(sourceRegistry)
      .where(
        and(eq(sourceRegistry.tenantSlug, tenantSlug), eq(sourceRegistry.domain, domain))
      )
      .get();
    // Content age is unknown until pages expose published dates — the
    // freshness penalty applies in scoreSource() the moment we know it.
    const ageDays: number | null = null;
    const input = scoreInputFor(domain, policy, row?.timesUsed ?? 0, ageDays);
    refs.push({
      rank: 0,
      url: c.url,
      title: c.title ?? "",
      domain,
      tier: input.tierIndex < 0 ? "unlisted" : (policy.tiers[input.tierIndex]?.name ?? "unlisted"),
      authorityScore: scoreSource(input),
      why: whyTrusted(input, policy),
    });
  }
  refs.sort((a, b) => b.authorityScore - a.authorityScore || a.url.localeCompare(b.url));
  return refs.map((r, i) => ({ ...r, rank: i + 1 }));
}
