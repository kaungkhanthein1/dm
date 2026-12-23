import { domainOf } from "./registry.js";

/**
 * Claim-level evidence rules — the factory's honesty gate.
 *
 *  - Every cited URL must have been retrieved and verified (2xx) by the
 *    fetch stage. An LLM-emitted URL outside that set is an invention and
 *    fails the job (AGENT.md rule 2).
 *  - Every claim carries evidence; claims with no evidence are dropped.
 *  - Evidence excerpts are clipped to <25 words.
 *  - A claim corroborated by only one domain is labelled `singleSource`.
 */

export const EXCERPT_MAX_WORDS = 25;

export interface RawEvidence {
  url: string;
  excerpt: string;
}

export interface RawFinding {
  claim: string;
  evidence: RawEvidence[];
  confidence?: "high" | "medium" | "low";
}

export interface VerifiedFinding {
  claim: string;
  evidence: RawEvidence[];
  confidence: "high" | "medium" | "low";
  singleSource: boolean;
}

export function clipExcerpt(excerpt: string): string {
  const words = excerpt.trim().split(/\s+/);
  if (words.length < EXCERPT_MAX_WORDS) return excerpt.trim();
  return `${words.slice(0, EXCERPT_MAX_WORDS - 1).join(" ")}…`;
}

/** Distinct registrable-ish hostnames among URLs (www-stripped). */
export function distinctDomains(urls: string[]): string[] {
  const set = new Set<string>();
  for (const u of urls) {
    const d = domainOf(u);
    if (d) set.add(d);
  }
  return [...set];
}

export function assertKnown(url: string, verified: Set<string>): void {
  if (!verified.has(url)) {
    throw new Error(
      `Research invented a source: ${url} was never retrieved — cite only verified passages`
    );
  }
}

/**
 * Gate the brief's `sources[]` against the verified set.
 * Empty verified set (search/fetch offline) → sources are stripped, not
 * failed: there is nothing to verify against, so nothing may be cited.
 */
export function gateSources<
  T extends { sources: Array<{ title: string; url: string }> }
>(brief: T, verified: Set<string>): void {
  if (verified.size === 0) {
    brief.sources = [];
    return;
  }
  for (const s of brief.sources) assertKnown(s.url, verified);
}

/**
 * Gate findings: unknown URL → throw (invention); no evidence → drop;
 * excerpts clipped; `singleSource` computed from distinct domains.
 */
export function gateFindings(
  findings: RawFinding[],
  verified: Set<string>
): VerifiedFinding[] {
  if (verified.size === 0) return [];
  const out: VerifiedFinding[] = [];
  for (const f of findings) {
    const evidence: RawEvidence[] = [];
    for (const e of f.evidence) {
      assertKnown(e.url, verified);
      evidence.push({ url: e.url, excerpt: clipExcerpt(e.excerpt) });
    }
    if (!evidence.length) continue; // a claim without evidence is not shipped
    out.push({
      claim: f.claim,
      evidence,
      confidence: f.confidence ?? "medium",
      singleSource: distinctDomains(evidence.map((e) => e.url)).length < 2,
    });
  }
  return out;
}
