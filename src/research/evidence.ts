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

/** Claims in a brief or dossier that carry a quoted passage, and the sites quoted. */
export function quotedEvidence(b: { findings?: unknown } | null | undefined): {
  claims: number;
  sites: number;
} {
  const findings = Array.isArray(b?.findings) ? (b.findings as Array<Partial<RawFinding> | null>) : [];
  const quoted = findings.map((f) =>
    (Array.isArray(f?.evidence) ? f.evidence : []).filter((e) => e?.url && e.excerpt?.trim())
  );
  return {
    claims: quoted.filter((q) => q.length > 0).length,
    sites: distinctDomains(quoted.flat().map((e) => e.url)).length,
  };
}

/**
 * True when at least one claim is backed by a quoted passage. A bare list
 * of pages does not count: nothing ties those pages to a claim.
 */
export function hasQuotedEvidence(b: { findings?: unknown } | null | undefined): boolean {
  return quotedEvidence(b).claims > 0;
}

/** Normalize text for substring matching (case, quotes, dashes, whitespace). */
export function normalizeForMatch(s: string): string {
  return s
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/(\u2026|\.{3})\s*$/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** True when `excerpt` appears verbatim (modulo whitespace/quotes) in `pageText`. */
export function isExcerptInText(excerpt: string, pageText: string): boolean {
  const needle = normalizeForMatch(excerpt);
  if (!needle) return false;
  return normalizeForMatch(pageText).includes(needle);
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
 * Gate findings: unknown URL → throw (invention); when `pageTextByUrl` is
 * given, excerpts not found as a substring of that URL's fetched text are
 * dropped; no surviving evidence → drop the finding; excerpts clipped;
 * `singleSource` computed from distinct domains.
 */
export function gateFindings(
  findings: RawFinding[],
  verified: Set<string>,
  pageTextByUrl?: Map<string, string>
): VerifiedFinding[] {
  if (verified.size === 0) return [];
  const out: VerifiedFinding[] = [];
  for (const f of findings) {
    const evidence: RawEvidence[] = [];
    for (const e of f.evidence) {
      assertKnown(e.url, verified);
      if (pageTextByUrl) {
        const text = pageTextByUrl.get(e.url) ?? "";
        if (!isExcerptInText(e.excerpt, text)) continue;
      }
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
