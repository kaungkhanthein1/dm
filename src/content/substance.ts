import type { Tenant } from "../tenants/loader.js";

export interface SubstanceCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface SubstanceReport {
  score: number; // 0-100
  maxScore: number;
  checks: SubstanceCheck[];
  /** Actionable, human/LLM-readable problems (fed to repair + editor). */
  issues: string[];
}

/**
 * A part passes quality only when every check passes (with 7 checks the
 * step size is ~14 points, so 90 == "all checks green"). Below this the
 * adaptive editor pass fires.
 */
export const SUBSTANCE_PASS_SCORE = 90;

type Pattern = [label: string, re: RegExp];

const OPENERS: Pattern[] = [
  ["clichéd opener", /\bin today'?s (?:fast-paced|ever-changing|competitive|digital|modern) world\b/i],
  ["clichéd opener", /\b(?:let'?s face it|it'?s no secret|at the end of the day|in this day and age)\b/i],
  ["clichéd opener", /\b(?:when it comes to|have you ever|imagine (?:a|if)|picture this)\b/i],
  ["hollow hook question", /\b(?:are you (?:tired|looking|ready|struggling)|do you (?:want|need|struggle))\b/i],
];

const FILLER: Pattern[] = [
  ["vague promise", /\btake [a-z ]{0,30}to the next level\b/i],
  [
    "vague promise",
    /\b(?:unlock (?:the |your )?(?:power|potential|value|growth)|elevate your|empower(?:ing)? (?:your|businesses)|transform your (?:business|operations))\b/i,
  ],
  [
    "hype word",
    /\b(?:seamless(?:ly)? (?:experience|integration|workflow|journey)|game.?changer|revolutioni[sz]e|state.of.the.art|cutting.edge|world.class|best.in.class|top.?notch|synergy|holistic (?:approach|solution))\b/i,
  ],
  [
    "corporate soup",
    /\b(?:drive (?:growth|value|results|success)|stay ahead of the curve|move the needle|regain control|unlock (?:the )?full potential)\b/i,
  ],
  [
    "empty claim",
    /\b(?:plays? a (?:vital|key|crucial) role|of utmost importance|crucial to your success|committed to (?:delivering|excellence)|dedicated to (?:your|delivering))\b/i,
  ],
];

/** Real, nameable things — what a reader can picture or verify. */
const GENERIC_OBJECTS =
  /\b(?:qr|pos|dashboard|checkout|terminal|inventory|receipt|menu|ordering|payment|invoice|database|api|integration|app|website|queue|queues|line|table|staff|customer|customers|owner|owners|cafe|cafes|coffee|latte|shop|store|order|orders|scan|phone|report|csv|ticket|kitchen|subscription|fee|price|cost)\b/gi;

/** Words that describe vibes instead of things. */
const ABSTRACT =
  /\b(?:solutions?|efficien\w*|productivity|growth|experience\w*|quality|process(?:es|ing)?|workflow|operation(?:s|al)?|strateg(?:y|ies|ic)|innovation|innovative|excellence|performance|scalab\w*|flexib\w*|control|seamless\w*|robust\w*|optimi[sz]\w*|enhanc\w*|empower\w*|leverage|holistic|success(?:ful)?|journey|landscape|ecosystem|synergy|potential|passion(?:ate)?|dedication|commitment|excellence)\b/gi;

const ABSTRACT_MAX_RATIO = 0.1;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

function splitSentences(text: string): string[] {
  const flat = text.replace(/\s+/g, " ").trim();
  // Break only after terminal punctuation followed by a capital/quote —
  // never inside "Next.js", "co-define.vercel.app" or "2.5".
  const parts = flat.split(/(?<=[.!?])\s+(?=[A-Z0-9"'(])/);
  return parts.map((s) => s.trim()).filter((s) => wordCount(s) >= 3);
}

function regexCount(text: string, re: RegExp): number {
  const flags = re.flags.includes("g") ? re.flags : re.flags + "g";
  return text.match(new RegExp(re.source, flags))?.length ?? 0;
}

/** Concrete tokens: numbers, money, years, tenant projects/tech/services, objects. */
export function concreteCount(text: string, tenant: Tenant): number {
  const specific: RegExp[] = [
    /\b\d+(?:[.,]\d+)?\s?(?:%|percent|hours?|days?|weeks?|months?|years?|users?|orders?|tables?|seats?|stores?|locations?|people|staff|minutes?|seconds?|terminals?|screens?)\b/i,
    /\$\s?\d/,
    /\b\d{4}\b/,
    ...tenant.caseStudies.map(
      (c) => new RegExp(`\\b${escapeRe(c.client)}\\b`, "i")
    ),
    ...tenant.caseStudies
      .flatMap((c) => c.tech)
      .map((t) => new RegExp(`\\b${escapeRe(t)}\\b`, "i")),
    ...tenant.services.map(
      (s) => new RegExp(`\\b${escapeRe(s.name.split(" ")[0] ?? "")}\\b`, "i")
    ),
    GENERIC_OBJECTS,
  ];
  return specific.reduce((n, re) => n + regexCount(text, re), 0);
}

function normalize(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isBoilerplateLine(line: string, tenant: Tenant): boolean {
  const n = normalize(line);
  if (n.length < 30) return false;
  const fact = tenant.seoAeo.geo.claimableFacts.find((f) => {
    const nf = normalize(f);
    return nf.length > 25 && (n.includes(nf) || nf.includes(n));
  });
  if (!fact) return false;
  // A fact glued to a concrete detail is legitimate; a naked fact is soup.
  return concreteCount(line, tenant) === 0;
}

/**
 * Deterministic substance scoring — the counterweight to form checkers.
 * Catches what "has a hook / has a CTA / has a number" never will:
 * filler, corporate boilerplate spliced in as its own line, and copy with
 * nothing concrete in it.
 *
 * kind: "caption" also enforces that claimable facts stay out of social
 * captions (they belong in the web body / AEO answer, where GEO scores
 * them anyway).
 */
export function scoreSubstance(
  text: string,
  tenant: Tenant,
  kind: "caption" | "body" = "caption"
): SubstanceReport {
  const clean = text.trim();
  const sentences = splitSentences(clean);
  const checks: SubstanceCheck[] = [];
  const issues: string[] = [];

  const add = (name: string, passed: boolean, detail: string, issue?: string) => {
    checks.push({ name, passed, detail });
    if (!passed && issue) issues.push(issue);
  };

  // 1. clichéd openers
  const openerHits = OPENERS.map(([, re]) => clean.match(re)?.[0]).filter(
    Boolean
  ) as string[];
  add(
    "No clichéd openers",
    openerHits.length === 0,
    openerHits.length ? `found: ${openerHits.slice(0, 2).join(", ")}` : "starts from the actual topic",
    openerHits.length
      ? `clichéd opener "${openerHits[0]}" — cut it and open on the concrete problem`
      : undefined
  );

  // 2. corporate filler
  const fillerHits = FILLER.map(([, re]) => clean.match(re)?.[0]).filter(
    Boolean
  ) as string[];
  add(
    "No corporate filler",
    fillerHits.length === 0,
    fillerHits.length ? `found: ${fillerHits.slice(0, 3).join(", ")}` : "no empty promises or hype words",
    fillerHits.length
      ? `corporate filler "${fillerHits[0]}" — replace with a specific outcome, number or object`
      : undefined
  );

  // 3. boilerplate splice (captions only — facts belong in the web body)
  if (kind === "caption") {
    const spliced = clean
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length >= 30 && isBoilerplateLine(l, tenant));
    add(
      "No boilerplate splice",
      spliced.length === 0,
      spliced.length
        ? `${spliced.length} line(s) restate a claimable fact with no detail`
        : "no naked fact lines",
      spliced.length
        ? `boilerplate line "${(spliced[0] ?? "").slice(0, 70)}…" — claimable facts belong in the web body/AEO answer; rewrite this caption line with a concrete detail`
        : undefined
    );
  }

  // 3b. naked fact sentences (body only — GEO needs the fact verbatim,
  //     readers need it attached to something concrete).
  if (kind === "body") {
    const dumps = sentences.filter((s) => {
      const ns = normalize(s);
      if (ns.length < 25) return false;
      return tenant.seoAeo.geo.claimableFacts.some((f) => {
        const nf = normalize(f);
        return (
          nf.length > 25 &&
          (ns.includes(nf) || nf.includes(ns)) &&
          ns.length <= nf.length * 1.15
        );
      });
    });
    add(
      "Facts carry context",
      dumps.length === 0,
      dumps.length
        ? `${dumps.length} claimable fact(s) restated as their own sentence`
        : "facts are woven into sentences with detail",
      dumps.length
        ? `naked fact "${(dumps[0] ?? "").slice(0, 70)}…" — keep the fact verbatim for GEO, but attach a concrete clause (a number, a phase, a project) to the same sentence`
        : undefined
    );
  }

  // 4. concrete specificity
  const concrete = concreteCount(clean, tenant);
  const minConcrete = kind === "caption" ? 3 : 6;
  add(
    "Concrete specificity",
    concrete >= minConcrete,
    `${concrete} concrete signal(s), need ≥ ${minConcrete}`,
    concrete < minConcrete
      ? `only ${concrete} concrete detail(s) — name a number, a shipped project, a tech term or a physical object`
      : undefined
  );

  // 5. abstract-word density
  const abstract = regexCount(clean, ABSTRACT);
  const words = wordCount(clean) || 1;
  const ratio = abstract / words;
  add(
    "Abstract-word density",
    ratio <= ABSTRACT_MAX_RATIO,
    `${abstract}/${words} words abstract (${Math.round(ratio * 100)}%, max ${ABSTRACT_MAX_RATIO * 100}%)`,
    ratio > ABSTRACT_MAX_RATIO
      ? `abstract-word density ${Math.round(ratio * 100)}% — swap abstract nouns for concrete ones`
      : undefined
  );

  // 6. sentence variety
  if (sentences.length >= 3) {
    const lens = sentences.map(wordCount);
    const mean = lens.reduce((a, b) => a + b, 0) / lens.length;
    const variance =
      lens.reduce((a, b) => a + (b - mean) ** 2, 0) / lens.length;
    const cv = mean > 0 ? Math.sqrt(variance) / mean : 0;
    const spread = Math.max(...lens) - Math.min(...lens);
    const varied = cv >= 0.25 || spread >= 5;
    add(
      "Sentence variety",
      varied,
      `${sentences.length} sentences, length spread ${spread} words`,
      varied
        ? undefined
        : "sentences are all the same length — mix short punchy lines with one longer one"
    );
  }

  // 7. vague sentences (long, no concrete token)
  if (sentences.length >= 3) {
    const vague = sentences.filter(
      (s) => wordCount(s) >= 12 && concreteCount(s, tenant) === 0
    );
    const allowed = Math.max(1, Math.floor(sentences.length * 0.34));
    add(
      "No vague sentences",
      vague.length <= allowed,
      `${vague.length} vague sentence(s), allowed ${allowed}`,
      vague.length > allowed
        ? `vague sentence "${(vague[0] ?? "").slice(0, 60)}…" has nothing a reader can picture — add a number, project or object`
        : undefined
    );
  }

  const score =
    checks.length > 0
      ? Math.round((checks.filter((c) => c.passed).length / checks.length) * 100)
      : 100;

  return { score, maxScore: 100, checks, issues };
}

export interface SubstancePart {
  key: string;
  report: SubstanceReport;
}

/** Score every caption plus the web body. */
export function scoreSubstanceParts(
  parts: Array<{ key: string; text: string; kind: "caption" | "body" }>,
  tenant: Tenant
): SubstancePart[] {
  return parts.map((p) => ({
    key: p.key,
    report: scoreSubstance(p.text, tenant, p.kind),
  }));
}

/** Average the per-part scores into one package-level report. */
export function aggregateSubstance(parts: SubstancePart[]): SubstanceReport {
  if (!parts.length) {
    return { score: 100, maxScore: 100, checks: [], issues: [] };
  }
  const score = Math.round(
    parts.reduce((a, p) => a + p.report.score, 0) / parts.length
  );
  return {
    score,
    maxScore: 100,
    checks: parts.flatMap((p) =>
      p.report.checks.map((c) => ({ ...c, name: `${p.key}: ${c.name}` }))
    ),
    issues: parts.flatMap((p) =>
      p.report.issues.map((i) => `${p.key}: ${i}`)
    ),
  };
}
