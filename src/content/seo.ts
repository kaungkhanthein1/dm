import type { Tenant } from "../tenants/loader.js";

export interface SeoCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface SeoReport {
  score: number; // 0-100
  maxScore: number;
  checks: SeoCheck[];
}

const CHARS = 300; // meta description / search snippet budget

function score(checks: SeoCheck[]): SeoReport {
  const maxScore = checks.length * 10;
  const value = checks.filter((c) => c.passed).length * 10;
  return { score: value, maxScore, checks };
}

/**
 * Deterministic SEO checks for a web/blog snippet.
 * Complements (does not replace) keyword research from the tenant config.
 */
export function scoreWebSnippet(
  snippet: { title: string; metaDescription: string; headings: string[]; body: string },
  tenant: Tenant
): SeoReport {
  const kw = tenant.seoAeo.primaryKeywords;
  const title = snippet.title.trim();
  const lower = (snippet.title + " " + snippet.metaDescription + " " + snippet.body).toLowerCase();

  const checks: SeoCheck[] = [
    {
      name: "Title length",
      passed: title.length >= 20 && title.length <= 60,
      detail: `${title.length} chars (aim 20–60)`,
    },
    {
      name: "Primary keyword in title",
      passed: kw.some((k) => title.toLowerCase().includes(k.toLowerCase().split(" ")[0] ?? "")),
      detail: kw.length ? `keywords: ${kw.slice(0, 3).join(", ")}` : "no keywords configured",
    },
    {
      name: "Meta description length",
      passed:
        snippet.metaDescription.trim().length >= 70 &&
        snippet.metaDescription.trim().length <= 160,
      detail: `${snippet.metaDescription.trim().length} chars (aim 70–160)`,
    },
    {
      name: "Keyword in meta description",
      passed: kw.some((k) => snippet.metaDescription.toLowerCase().includes(k.toLowerCase().split(" ")[0] ?? "")),
      detail: "first primary keyword present in meta",
    },
    {
      name: "Keyword in body",
      passed: kw.some((k) => lower.includes(k.toLowerCase())),
      detail: "at least one primary keyword appears in body copy",
    },
    {
      name: "Heading structure",
      passed: snippet.headings.length >= 2 && snippet.headings.every((h) => h.length <= 70),
      detail: `${snippet.headings.length} H2/H3 headings, each ≤ 70 chars`,
    },
    {
      name: "One H1-style title, scannable body",
      passed: snippet.body.split("\n").filter((l) => l.trim()).length >= 3,
      detail: "body has multiple paragraphs/lines",
    },
    {
      name: "Length",
      passed: snippet.body.trim().length >= 400 && snippet.body.trim().length <= 2500,
      detail: `${snippet.body.trim().length} chars (aim 400–2500)`,
    },
    {
      name: "Search-snippet budget",
      passed: (snippet.title + snippet.metaDescription).length <= CHARS + 100,
      detail: "title + meta fit a SERP result",
    },
    {
      name: "Internal/external proof link",
      passed: snippet.body.includes("http"),
      detail: "at least one verifiable link in body",
    },
  ];
  return score(checks);
}

export interface SocialReport extends SeoReport {}

/** Deterministic checks for a social caption. */
export function scoreSocial(
  caption: string,
  tenant: Tenant
): SocialReport {
  const text = caption.trim();
  const kw = tenant.seoAeo.primaryKeywords;
  const lines = text.split("\n").filter((l) => l.trim());

  const checks: SeoCheck[] = [
    {
      name: "Hook in first line",
      // First line if the caption is structured; fall back to the first
      // sentence for single-paragraph captions.
      passed: (() => {
        const first = lines[0] ?? "";
        const hook = first.length <= 200 ? first : first.split(/(?<=[.!?])\s/)[0] ?? "";
        return hook.trim().length >= 10 && hook.trim().length <= 200;
      })(),
      detail: `first line ${Math.min((lines[0] ?? "").length, 200)} chars`,
    },
    {
      name: "Keyword / service language",
      passed:
        kw.some((k) => text.toLowerCase().includes(k.toLowerCase())) ||
        tenant.services.some((s) =>
          text.toLowerCase().includes(s.name.toLowerCase().split(" ")[0] ?? "")
        ),
      detail: "mentions a primary keyword or service term",
    },
    {
      name: "Scannable structure",
      passed: lines.length >= 3,
      detail: `${lines.length} lines — short paragraphs or line breaks`,
    },
    {
      name: "Call to action",
      passed: /\b(comment|dm|book|schedule|try|start|reply|link|learn more|tell us|message|talk|contact|reach out|get in touch|visit|upgrade)\b/i.test(text),
      detail: "contains an explicit next step",
    },
    {
      name: "Length",
      passed: text.length >= 120 && text.length <= 3000,
      detail: `${text.length} chars`,
    },
    {
      name: "Proof / specificity",
      passed: /\b(\d+|mingalar|apple things|ramon|next\.js|react|pos|qr)\b/i.test(text),
      detail: "includes a concrete number, project or tech proof",
    },
    {
      name: "Hashtag discipline",
      passed: (text.match(/#/g) ?? []).length <= 5,
      detail: `${(text.match(/#/g) ?? []).length} hashtags (≤ 5)`,
    },
    {
      name: "No unverifiable superlatives",
      passed: !/\b(best|world-class|top #1|number one|leading)\b/i.test(text),
      detail: "avoids claims we can't back with proof",
    },
    {
      name: "Brand voice: plain language",
      passed: !/\b(synergy|disrupt|cutting-edge|revolutionize|game-changer)\b/i.test(text),
      detail: "no buzzword filler",
    },
    {
      name: "Emoji restraint",
      passed: (text.match(/\p{Extended_Pictographic}/gu) ?? []).length <= 4,
      detail: `${(text.match(/\p{Extended_Pictographic}/gu) ?? []).length} emoji (≤ 4)`,
    },
  ];
  return score(checks);
}
