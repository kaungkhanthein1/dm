import { z } from "zod";
import { chatJson, type ChatMessage } from "../llm/client.js";
import { assertLanguage, LanguageError, type LangField } from "../content/language.js";
import type { ResearchBrief } from "../research/pipeline.js";
import type { Tenant } from "../tenants/loader.js";

/**
 * Dossier builder — turns a *gated* research brief into a presentation-ready
 * dossier (Phase 3 of the factory vision).
 *
 * Split of trust:
 *  - findings + references come from the brief (already verified against
 *    fetched pages) and are copied in code — the LLM never re-creates them;
 *  - the LLM writes the narrative (summary, talking points, notes, samples)
 *    strictly in the requested language, and may not introduce any URL that
 *    isn't in the brief's verified set.
 */

export const dossierSchema = z.object({
  /** Narrative language (amendment 5): en | my. */
  language: z.enum(["en", "my"]),
  topic: z.string().min(1),
  /** One-screen summary — the presenter's first read. */
  summary: z.string().min(1),
  /** Claim + evidence + confidence + single-source label (from the brief). */
  findings: z.array(
    z.object({
      claim: z.string(),
      evidence: z.array(z.object({ url: z.string(), excerpt: z.string() })),
      confidence: z.enum(["high", "medium", "low"]),
      singleSource: z.boolean(),
    })
  ),
  /** Ranked references with one-line why-trusted (from the brief). */
  references: z.array(
    z.object({
      rank: z.number(),
      url: z.string(),
      title: z.string(),
      domain: z.string(),
      tier: z.string(),
      authorityScore: z.number(),
      why: z.string(),
    })
  ),
  talkingPoints: z.array(z.string()).min(1),
  /** Caveats, open questions, what NOT to claim. */
  notes: z.string(),
  samples: z.object({
    kind: z.enum(["company", "channel"]),
    items: z.array(z.object({ title: z.string(), body: z.string() })),
  }),
});

export type Dossier = z.infer<typeof dossierSchema>;

export interface DossierInput {
  topic: string;
  brief: ResearchBrief;
  tenant: Tenant;
  language: "en" | "my";
}

const URL_RE = /https?:\/\/[^\s<>"')\]]+/g;

/**
 * Narrative fields may only link to URLs the brief already verified —
 * same honesty gate as research (invention fails the job).
 */
export function assertNoInventedUrls(dossier: Dossier, allowed: Set<string>): void {
  const narrative = [
    dossier.summary,
    dossier.notes,
    ...dossier.talkingPoints,
    ...dossier.samples.items.flatMap((s) => [s.title, s.body]),
  ].join("\n");
  for (const match of narrative.match(URL_RE) ?? []) {
    const url = match.replace(/[.,;:!?]+$/, "");
    if (!allowed.has(url)) {
      throw new Error(
        `Dossier invented a source: ${url} is not in the verified brief`
      );
    }
  }
}

export function verifiedUrlsOf(brief: ResearchBrief): Set<string> {
  return new Set([
    ...brief.sources.map((s) => s.url),
    ...brief.findings.flatMap((f) => f.evidence.map((e) => e.url)),
    ...brief.references.map((r) => r.url),
  ]);
}

const CLAIM_NUMBER_RE = /(?:\$\d[\d,.]*(?:[kmb])?|\b\d[\d,.]*%|\b\d[\d,.]*(?:x|[kmb])\b|\b\d{2,}(?:[,.]\d+)*\b)/gi;

/**
 * Talking points may not introduce numeric claims (percentages, prices,
 * multipliers, multi-digit figures) absent from the verified brief.
 */
export function assertGroundedTalkingPoints(
  talkingPoints: string[],
  brief: ResearchBrief
): void {
  const corpus = [
    brief.topic,
    brief.objective,
    ...brief.findings.flatMap((f) => [f.claim, ...f.evidence.map((e) => e.excerpt)]),
    ...brief.references.map((r) => `${r.title} ${r.why}`),
    ...brief.painPoints,
    ...brief.trendingAngles,
    ...brief.outreachAngles,
    ...brief.contentIdeas,
  ]
    .join("\n")
    .toLowerCase()
    .replace(/,/g, "");

  for (const tp of talkingPoints) {
    for (const raw of tp.match(CLAIM_NUMBER_RE) ?? []) {
      const token = raw.toLowerCase().replace(/,/g, "");
      if (!corpus.includes(token)) {
        throw new Error(
          `Dossier talking point introduces ungrounded claim "${raw}": "${tp.slice(0, 120)}"`
        );
      }
    }
  }
}

const LANG_NAME = { en: "English", my: "Burmese (Myanmar)" } as const;

export async function runDossier(input: DossierInput): Promise<Dossier> {
  const { brief, tenant, language, topic } = input;
  const kind = tenant.kind; // company → posts/outreach · channel → episode/script

  const messages: ChatMessage[] = [
    {
      role: "system",
      content: `You assemble a presentation dossier for "${tenant.brand.name}" from an already-verified research brief.
Rules:
- Write ALL narrative sections in ${LANG_NAME[language]}. Citations (urls, quoted excerpts) keep their original language.${
        language === "my"
          ? `
- MACHINE CHECK (Burmese): in EVERY narrative field (summary, talkingPoints, notes, samples) at least 50% of the letters must be Myanmar-script characters — English-heavy fields are rejected by code and the job is retried once. Write pure Burmese; keep only real names, brand names and urls in Latin script.`
          : ""
      }
- Use ONLY the brief's findings and references below — never add a url, quote, number or claim that is not in the brief.
- Samples are ${kind === "channel" ? "for an audiobook channel: an episode outline and a Burmese script opening" : "for a company: a social post and an outreach opener"}.
- Notes = caveats and open questions a presenter must know (single-source claims, freshness gaps).

Research brief:
${JSON.stringify(
        {
          topic: brief.topic,
          objective: brief.objective,
          findings: brief.findings,
          references: brief.references,
          painPoints: brief.painPoints.slice(0, 6),
          trendingAngles: brief.trendingAngles.slice(0, 5),
        },
        null,
        2
      )}`,
    },
    {
      role: "user",
      content: `DOSSIER REQUEST
Language: ${language}
Topic: ${topic}

Return a JSON object with EXACTLY this shape:
{
  "summary": string,                            // one screen, 6-10 sentences, in ${LANG_NAME[language]}
  "talkingPoints": string[],                    // 5-8 presentation-ready points
  "notes": string,                              // caveats + open questions
  "samples": { "items": [{ "title": string, "body": string }] }  // 2-3 ready-to-use samples for a ${kind} workspace
}`,
    },
  ];

  /** The LLM-written narrative — what the language guard judges. */
  const narrativeFields = (d: Dossier): LangField[] => [
    { name: "summary", text: d.summary },
    ...d.talkingPoints.map((t, i) => ({ name: `talkingPoints[${i}]`, text: t })),
    { name: "notes", text: d.notes },
    ...d.samples.items.flatMap((s, i) => [
      { name: `samples[${i}].title`, text: s.title },
      { name: `samples[${i}].body`, text: s.body },
    ]),
  ];

  // Two attempts max: on a language violation OR an invented url the retry
  // repeats the request with the exact problem spelled out, then the job
  // fails readably. The gates stay final — a retry never loosens them.
  let languageFailure: LanguageError | undefined;
  let urlFailure: string | undefined;
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (languageFailure) {
      messages[1]!.content = `${messages[1]!.content}

LANGUAGE RETRY — your previous answer failed the Burmese-language guard:
${languageFailure.message}
Rewrite EVERY narrative field above in Burmese (Myanmar script). Keep urls and quoted excerpts unchanged.`;
    }
    if (urlFailure) {
      messages[1]!.content = `${messages[1]!.content}

SOURCE RETRY — your previous answer cited a url that is NOT in the verified brief:
${urlFailure}
Delete it. Cite only urls that appear in the Research brief above (this exact failure was seen live in Phase B).`;
    }

    const raw = await chatJson(messages, { temperature: 0.5, maxTokens: 3072 });
    const rawSamples = (raw as { samples?: unknown }).samples;
    const items = Array.isArray(rawSamples)
      ? rawSamples
      : Array.isArray((rawSamples as { items?: unknown })?.items)
        ? ((rawSamples as { items: unknown[] }).items as Array<{ title: string; body: string }>)
        : [];
    const parsed = dossierSchema.safeParse({
      ...(raw as Record<string, unknown>),
      language,
      topic,
      findings: brief.findings,
      references: brief.references,
      samples: { kind, items },
    });
    if (!parsed.success) {
      throw new Error(
        `Dossier output failed validation: ${parsed.error.issues
          .map((i) => `${i.path.join(".")}: ${i.message}`)
          .join("; ")}`
      );
    }

    try {
      assertLanguage(narrativeFields(parsed.data), language);
    } catch (err) {
      if (err instanceof LanguageError && attempt === 1) {
        languageFailure = err;
        continue;
      }
      throw err;
    }

    try {
      assertNoInventedUrls(parsed.data, verifiedUrlsOf(brief));
      assertGroundedTalkingPoints(parsed.data.talkingPoints, brief);
    } catch (err) {
      // Phase B: a live run died on one hallucinated invite link. One
      // corrective retry, then the gate fails the job as before.
      if (attempt === 1) {
        urlFailure = err instanceof Error ? err.message : String(err);
        continue;
      }
      throw err;
    }
    return parsed.data;
  }
  /* istanbul ignore next — the loop always returns or throws. */
  throw languageFailure ?? new Error(urlFailure ?? "Dossier build failed");
}
