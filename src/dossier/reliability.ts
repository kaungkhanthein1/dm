import { env } from "../config.js";
import type { Dossier } from "./pipeline.js";

/**
 * Deterministic dossier reliability check (FACTORY.md Phase F).
 *
 * Every metric and the "thin" verdict are computed in code — never by the LLM.
 * Below the configured thresholds a dossier is marked `thin` and must NEVER
 * be presented as presentation-ready (dashboard, PDF, Markdown, Telegram).
 */

export interface ReliabilityThresholds {
  minDomains: number;
  maxSingleSourceShare: number;
  minClaims: number;
}

export interface DomainDates {
  firstSeen: Date | number;
  lastSeen: Date | number;
}

export interface ReliabilityReport {
  independentDomains: number;
  domains: string[];
  sourcesByTier: Record<string, number>;
  freshnessRange: {
    oldest: string | null;
    newest: string | null;
    label: string;
  };
  totalClaims: number;
  singleSourceClaims: number;
  /** 0..1 share of claims backed by only one domain (0 when no claims). */
  singleSourceShare: number;
  thresholds: ReliabilityThresholds;
  thin: boolean;
  /** Human-readable reasons when `thin === true`. */
  reasons: string[];
  presentationReady: boolean;
}

export function reliabilityThresholds(): ReliabilityThresholds {
  return {
    minDomains: env.DOSSIER_MIN_DOMAINS,
    maxSingleSourceShare: env.DOSSIER_MAX_SINGLE_SOURCE_SHARE,
    minClaims: env.DOSSIER_MIN_CLAIMS,
  };
}

function normalizeDomain(raw: string): string {
  const s = raw.trim().toLowerCase();
  if (!s) return "";
  try {
    const u = s.includes("://") ? new URL(s) : new URL(`https://${s}`);
    return u.hostname.replace(/^www\./, "");
  } catch {
    return s.replace(/^www\./, "").split("/")[0] ?? "";
  }
}

function toDay(d: Date | number): string {
  const ms = d instanceof Date ? d.getTime() : d;
  return new Date(ms).toISOString().slice(0, 10);
}

export function formatTiers(sourcesByTier: Record<string, number>): string {
  const entries = Object.entries(sourcesByTier).sort(([a], [b]) => a.localeCompare(b));
  if (!entries.length) return "none";
  return entries.map(([tier, count]) => `${tier}: ${count}`).join(", ");
}

export function computeReliability(
  dossier: Pick<Dossier, "findings" | "references">,
  thresholds: ReliabilityThresholds = reliabilityThresholds(),
  domainDates?: Record<string, DomainDates>
): ReliabilityReport {
  const domainSet = new Set<string>();
  const sourcesByTier: Record<string, number> = {};

  for (const r of dossier.references ?? []) {
    const d = normalizeDomain(r.domain || r.url);
    if (d) domainSet.add(d);
    const tier = (r.tier || "unknown").trim().toLowerCase();
    sourcesByTier[tier] = (sourcesByTier[tier] ?? 0) + 1;
  }

  for (const f of dossier.findings ?? []) {
    for (const e of f.evidence ?? []) {
      const d = normalizeDomain(e.url);
      if (d) domainSet.add(d);
    }
  }

  const domains = [...domainSet].sort();
  const independentDomains = domains.length;

  // Freshness range comes strictly from recorded source_registry timestamps —
  // never invented when absent.
  let minMs = Infinity;
  let maxMs = -Infinity;
  if (domainDates) {
    for (const d of domains) {
      const rec = domainDates[d];
      if (!rec) continue;
      const first = rec.firstSeen instanceof Date ? rec.firstSeen.getTime() : rec.firstSeen;
      const last = rec.lastSeen instanceof Date ? rec.lastSeen.getTime() : rec.lastSeen;
      if (Number.isFinite(first) && first < minMs) minMs = first;
      if (Number.isFinite(last) && last > maxMs) maxMs = last;
    }
  }
  const oldest = Number.isFinite(minMs) ? toDay(minMs) : null;
  const newest = Number.isFinite(maxMs) ? toDay(maxMs) : null;
  const label =
    oldest && newest ? (oldest === newest ? oldest : `${oldest} – ${newest}`) : "unknown";

  const findings = dossier.findings ?? [];
  const totalClaims = findings.length;
  const singleSourceClaims = findings.filter((f) => Boolean(f.singleSource)).length;
  const singleSourceShare =
    totalClaims > 0 ? Math.round((singleSourceClaims / totalClaims) * 100) / 100 : 0;

  const reasons: string[] = [];
  if (independentDomains < thresholds.minDomains) {
    reasons.push(
      `only ${independentDomains} independent domain${independentDomains === 1 ? "" : "s"} (min ${thresholds.minDomains})`
    );
  }
  if (totalClaims < thresholds.minClaims) {
    reasons.push(
      `only ${totalClaims} verified claim${totalClaims === 1 ? "" : "s"} (min ${thresholds.minClaims})`
    );
  }
  if (totalClaims > 0 && singleSourceShare > thresholds.maxSingleSourceShare) {
    const pct = Math.round(singleSourceShare * 100);
    const maxPct = Math.round(thresholds.maxSingleSourceShare * 100);
    reasons.push(`${pct}% single-source claims (max ${maxPct}%)`);
  }

  const thin = reasons.length > 0;
  return {
    independentDomains,
    domains,
    sourcesByTier,
    freshnessRange: { oldest, newest, label },
    totalClaims,
    singleSourceClaims,
    singleSourceShare,
    thresholds,
    thin,
    reasons,
    presentationReady: !thin,
  };
}
