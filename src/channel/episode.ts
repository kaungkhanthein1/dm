import { z } from "zod";
import { chatJson, type ChatMessage } from "../llm/client.js";
import { assertLanguage, LanguageError, type LangField } from "../content/language.js";
import { readingDecision } from "./rights.js";
import type { ScoutBook } from "./scout.js";
import type { Tenant } from "../tenants/loader.js";

/**
 * Episode plan → Burmese script draft (FACTORY.md Phase 4).
 *
 * Trust split:
 *  - the RIGHTS decision (full-reading vs commentary-only) is computed in
 *    code from the book's rights record and FORCED onto the plan — a
 *    verbatim episode for a book without full-reading rights is stripped
 *    in code, so a misbehaving model can never ship one;
 *  - the LLM drafts episodes, the Burmese script opening and the bilingual
 *    titles/description/keywords;
 *  - `needsNarratorReview` is always true: every draft is a draft.
 */

export const episodePlanSchema = z.object({
  language: z.enum(["en", "my"]),
  /** Forced by the rights gate — never trusted from the LLM. */
  mode: z.enum(["full-reading", "commentary-only"]),
  book: z.object({ title: z.string(), author: z.string() }),
  episodes: z
    .array(
      z.object({
        n: z.number().int(),
        title: z.string(),
        summary: z.string(),
        minutes: z.number(),
        /** Reads from the text word-for-word — stripped without rights. */
        verbatim: z.boolean().default(false),
      })
    )
    .default([]),
  scriptOpening: z.string().default(""),
  /** Always true in code: drafts need the narrator's review. */
  needsNarratorReview: z.boolean(),
  titles: z
    .object({ my: z.string(), en: z.string() })
    .default({ my: "", en: "" }),
  description: z
    .object({ my: z.string(), en: z.string() })
    .default({ my: "", en: "" }),
  keywords: z
    .object({ my: z.array(z.string()), en: z.array(z.string()) })
    .default({ my: [], en: [] }),
  notes: z.string().default(""),
});
export type EpisodePlan = z.infer<typeof episodePlanSchema>;

export interface EpisodeInput {
  book: ScoutBook;
  tenant: Tenant;
  language?: "en" | "my";
}

const URL_RE = /https?:\/\/[^\s<>"')\]]+/g;

/** The narrative may only link the book's own verified source. */
export function assertNoInventedUrls(plan: EpisodePlan, allowed: Set<string>): void {
  const narrative = [
    plan.scriptOpening,
    plan.notes,
    plan.description.my,
    plan.description.en,
    ...plan.episodes.map((e) => `${e.title} ${e.summary}`),
    ...plan.titles.my.split("\n"),
    plan.titles.en,
  ].join("\n");
  for (const match of narrative.match(URL_RE) ?? []) {
    const url = match.replace(/[.,;:!?]+$/, "");
    if (!allowed.has(url)) {
      throw new Error(`Episode plan invented a source: ${url} is not verified`);
    }
  }
}

/**
 * Hard gate: the plan's mode is the rights decision, full stop. When the
 * book may not be read in full, every verbatim episode is dropped — the
 * plan ships commentary-only or not at all.
 */
export function applyRightsGate(
  plan: EpisodePlan,
  decision: ReturnType<typeof readingDecision>
): EpisodePlan {
  const gated: EpisodePlan = { ...plan, mode: decision.mode };
  if (!decision.allowed) {
    gated.episodes = plan.episodes
      .filter((e) => !e.verbatim)
      .map((e) => ({ ...e, verbatim: false }));
    gated.notes = `${plan.notes ? `${plan.notes}\n` : ""}Rights: ${decision.reason}.`;
  }
  return gated;
}

export async function runEpisode(input: EpisodeInput): Promise<EpisodePlan> {
  const { book, tenant } = input;
  const language = input.language ?? tenant.channel?.language ?? "my";
  const decision = readingDecision(book.rights, tenant.channel);
  const channel = tenant.channel;

  const messages: ChatMessage[] = [
    {
      role: "system",
      content: `You produce episode plans for a ${language === "my" ? "Burmese" : "English"} audiobook channel ("${tenant.brand.name}").
Audience: ${channel?.audience ?? "listeners"}
Taste — want: ${channel?.taste.want.join("; ") || "n/a"}
Taste — avoid: ${channel?.taste.avoid.join("; ") || "n/a"}

Book under consideration:
${JSON.stringify(
        {
          title: book.title,
          author: book.author,
          summary: book.summary,
          whyFit: book.whyFit,
          scores: book.scores,
          rights: book.rights,
          readingDecision: decision,
        },
        null,
        2
      )}

Rules:
- Rights mode is decided by the code above — respect it exactly. Mark an episode "verbatim" ONLY if it reads the book word-for-word (requires full-reading rights).
- scriptOpening is a draft in natural spoken ${language === "my" ? "Burmese" : "English"}; it ALWAYS needs the narrator's review.${
        language === "my"
          ? `
- MACHINE CHECK (Burmese): in scriptOpening, every episode title/summary, titles.my, description.my, keywords.my and notes at least 50% of the letters must be Myanmar-script characters — English-heavy fields are rejected by code and the job is retried once. Write pure Burmese; keep only book titles, names and urls in Latin script.`
          : ""
      }
- Provide bilingual titles/description/keywords (my + en).
- Never include a url except the book's verified source.`,
    },
    {
      role: "user",
      content: `EPISODE REQUEST
Language: ${language}
Book: ${book.title} by ${book.author}
Rights mode: ${decision.mode}

Return a JSON object:
{
  "episodes": [{ "n": number, "title": string, "summary": string, "minutes": number, "verbatim": boolean }],
  "scriptOpening": string,          // 4-8 sentences in ${language === "my" ? "Burmese" : "English"}
  "titles": { "my": string, "en": string },
  "description": { "my": string, "en": string },
  "keywords": { "my": string[], "en": string[] },   // 5-8 each
  "notes": string                   // production notes for the narrator
}`,
    },
  ];

  // Burmese half of the plan only — titles.en / description.en are English
  // by design, and the book's own title/author are not our narrative.
  const narrativeFields = (p: EpisodePlan): LangField[] => [
    { name: "scriptOpening", text: p.scriptOpening },
    ...p.episodes.flatMap((e, i) => [
      { name: `episodes[${i}].title`, text: e.title },
      { name: `episodes[${i}].summary`, text: e.summary },
    ]),
    { name: "titles.my", text: p.titles.my },
    { name: "description.my", text: p.description.my },
    { name: "keywords.my", text: p.keywords.my.join(" ") },
    { name: "notes", text: p.notes },
  ];

  // Two attempts max: retry once with the violation spelled out, then fail
  // with a readable error (Phase A2 — the guard is code, not the prompt).
  let languageFailure: LanguageError | undefined;
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (languageFailure) {
      messages[1]!.content = `${messages[1]!.content}

LANGUAGE RETRY — your previous answer failed the Burmese-language guard:
${languageFailure.message}
Rewrite every Burmese field above (scriptOpening, episodes, titles.my, description.my, keywords.my, notes) in Burmese (Myanmar script). Keep the English half and urls unchanged.`;
    }

    const raw = await chatJson<Record<string, unknown>>(messages, {
      temperature: 0.5,
      maxTokens: 3072,
    });

    const parsed = episodePlanSchema.safeParse({
      ...raw,
      language,
      mode: decision.mode, // forced even before the gate
      book: { title: book.title, author: book.author },
      needsNarratorReview: true, // drafts are drafts — always
    });
    if (!parsed.success) {
      throw new Error(
        `Episode output failed validation: ${parsed.error.issues
          .map((i) => `${i.path.join(".")}: ${i.message}`)
          .join("; ")}`
      );
    }

    // Judge the MODEL's output before the rights gate appends its
    // code-generated English rights line to notes.
    try {
      assertLanguage(narrativeFields(parsed.data), language);
    } catch (err) {
      if (err instanceof LanguageError && attempt === 1) {
        languageFailure = err;
        continue;
      }
      throw err;
    }

    const plan = applyRightsGate(parsed.data, decision);
    plan.needsNarratorReview = true;
    plan.mode = decision.mode;
    assertNoInventedUrls(plan, new Set([book.source.url]));

    console.log(
      `[episode] "${book.title}": mode=${plan.mode}, ` +
        `${plan.episodes.length} episodes (${plan.episodes.filter((e) => e.verbatim).length} verbatim kept)`
    );
    return plan;
  }
  /* istanbul ignore next — the loop always returns or throws. */
  throw languageFailure ?? new Error("Episode plan build failed");
}
