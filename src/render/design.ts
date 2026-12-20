import type { Tenant } from "../tenants/loader.js";
import type { ContentPackage } from "../content/copywriter.js";

export type Variant = "hero" | "proof" | "carousel";

/**
 * What a carousel slide is FOR. Four distinct roles per set — never two
 * slides with the same body (that was the "same picture twice" bug).
 *  - hook        headline + subline (cover)
 *  - insight     the three things that matter
 *  - proof       a real case study with metrics and stack
 *  - deliverables what the buyer actually receives
 *  - detail      the direct AEO answer
 *  - cta         one next step
 */
export type CarouselRole =
  | "hook"
  | "insight"
  | "proof"
  | "deliverables"
  | "detail"
  | "cta";

export interface Slide {
  key: string;
  variant: Variant;
  width: number;
  height: number;
  html: string;
}

export interface DesignSet {
  name: string;
  variants: Variant[];
}

/**
 * Design sets cycle on "Regenerate Design": default ships everything,
 * regenerations offer tighter alternatives.
 */
export const DESIGN_SETS: DesignSet[] = [
  { name: "full", variants: ["hero", "proof", "carousel"] },
  { name: "cards", variants: ["hero", "proof"] },
  { name: "carousel-only", variants: ["carousel"] },
];

export function nextDesignSet(current: number): number {
  return (current + 1) % DESIGN_SETS.length;
}

/** Words that never make a good line ending. */
const HANGING = new Set([
  "a","an","the","of","to","in","on","for","and","or","but","nor","so","as","at",
  "by","from","with","into","onto","over","under","than","then","if","when","while",
  "because","although","though","about","after","before","up","out","off","is","are",
  "am","was","were","be","been","being","it","its","this","that","these","those",
  "their","our","your","my","his","her","we","you","they","he","she",
]);
const RELATIVE = /^(?:who|whom|whose|which|that|when|where|while|if|because|although|though)$/;

/**
 * Strip markdown/emoji noise and clamp to n words — without leaving a
 * half-sentence on a slide. Prefers a real sentence boundary, then drops
 * an unfinished relative clause ("…leads who expect a"), then any
 * dangling function word.
 */
function clamp(text: string, words: number): string {
  const clean = text
    .replace(/[*_`#>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const all = clean.split(" ");
  if (all.length <= words) return clean;

  let cut = all.slice(0, words);

  // 1. A complete sentence inside the budget reads better than an ellipsis.
  for (let i = cut.length - 1; i >= Math.floor(words * 0.5); i--) {
    if (/[.!?]$/.test(cut[i] ?? "")) {
      return cut
        .slice(0, i + 1)
        .join(" ")
        .replace(/[.,;:!?—-]+$/, "");
    }
  }

  // 2. Cut an unfinished relative clause: "…leads who expect a" → "…leads".
  for (let i = cut.length - 1; i >= Math.max(4, cut.length - 6); i--) {
    if (RELATIVE.test((cut[i] ?? "").toLowerCase())) {
      cut = cut.slice(0, i);
      break;
    }
  }

  // 3. Never end on a preposition/article/auxiliary.
  while (
    cut.length > 4 &&
    HANGING.has((cut[cut.length - 1] ?? "").toLowerCase().replace(/[^a-z]/g, ""))
  ) {
    cut.pop();
  }

  if (cut.length < 4) cut = all.slice(0, words);
  return cut.join(" ").replace(/[.,;:!?—-]+$/, "") + "…";
}

function firstLine(text: string): string {
  return text.split("\n").map((l) => l.trim()).find((l) => l.length > 0) ?? "";
}

/** A CTA-ish sentence from the caption, or the tagline as fallback. */
function extractCta(pkg: ContentPackage, tenant: Tenant): string {
  for (const v of pkg.channels) {
    const sentences = v.caption.split(/(?<=[.!?])\s+/);
    const cta = sentences.find((s) =>
      /\b(comment|dm|reply|book|schedule|learn more|message|tell us|start)\b/i.test(s)
    );
    if (cta) return clamp(cta, 18);
  }
  return tenant.brand.tagline;
}

/** The case study referenced in copy, else the first one. */
function extractProof(tenant: Tenant, pkg: ContentPackage): Tenant["caseStudies"][number] {
  const haystack = [
    ...pkg.channels.map((c) => c.caption),
    pkg.webSnippet.body,
    pkg.shortFormScript,
  ]
    .join(" ")
    .toLowerCase();
  return (
    tenant.caseStudies.find((c) => haystack.includes(c.client.toLowerCase())) ??
    tenant.caseStudies[0] ??
    {
      slug: "proof",
      client: tenant.brand.name,
      summary: tenant.brand.description,
      metrics: [],
      tech: [],
    }
  );
}

function serviceOf(pkg: ContentPackage, tenant: Tenant) {
  return tenant.services.find((s) => s.slug === pkg.serviceSlug);
}

export interface SlideContent {
  brand: string;
  tagline: string;
  website: string;
  headline: string;
  subline: string;
  bullets: string[];
  deliverables: string[];
  answer: { question: string; answer: string };
  proof: {
    client: string;
    summary: string;
    metrics: string[];
    tech: string[];
  };
  cta: string;
  service: string;
}

/**
 * Four carousel roles for a set, skipping any role already shown by a
 * standalone card in the same album (a hero already carries the hook, a
 * proof card already carries the case study) so no two images repeat.
 */
export function carouselRoles(
  set: DesignSet
): CarouselRole[] {
  const blocked = new Set<CarouselRole>();
  if (set.variants.includes("hero")) blocked.add("hook");
  if (set.variants.includes("proof")) blocked.add("proof");
  const story = (["hook", "insight", "proof", "deliverables", "detail"] as const).filter(
    (r) => !blocked.has(r)
  );
  // Always end on the next step; exactly four slides.
  return [...story.slice(0, 3), "cta"];
}

/** Deterministic extraction of slide copy from the content package. */
export function buildSlideContent(pkg: ContentPackage, tenant: Tenant): SlideContent {
  const primary = pkg.channels.find((c) => c.channel === "linkedin") ?? pkg.channels[0];
  const caption = primary?.caption ?? "";
  const headline = clamp(
    firstLine(caption) || pkg.webSnippet.title || tenant.brand.tagline,
    12
  );
  const subline = clamp(
    pkg.webSnippet.metaDescription ||
      caption.split("\n").slice(1, 3).join(" ") ||
      pkg.aeoReport.answerBlock.answer,
    24
  );
  const bullets = pkg.webSnippet.headings.slice(0, 3).map((h) => clamp(h, 10));
  const proof = extractProof(tenant, pkg);
  const svc = serviceOf(pkg, tenant);

  return {
    brand: tenant.brand.name,
    tagline: tenant.brand.tagline,
    website: tenant.brand.links.website ?? "",
    headline,
    subline,
    bullets: bullets.length ? bullets : [clamp(pkg.aeoReport.answerBlock.question, 12)],
    deliverables: (svc?.deliverables ?? []).slice(0, 4).map((d) => clamp(d, 10)),
    answer: {
      question: clamp(pkg.aeoReport.answerBlock.question, 14),
      answer: clamp(pkg.aeoReport.answerBlock.answer, 42),
    },
    proof: {
      client: proof.client,
      summary: clamp(proof.summary, 26),
      metrics: proof.metrics.slice(0, 3),
      tech: proof.tech.slice(0, 5),
    },
    cta: extractCta(pkg, tenant),
    service: svc?.name ?? tenant.brand.name,
  };
}

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
