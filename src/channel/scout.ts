import { z } from "zod";
import { chatJson, type ChatMessage } from "../llm/client.js";
import { gatherSearchResults } from "../research/pipeline.js";
import {
  fetchResearchPages,
  emptyFetchResult,
  type FetchResult,
} from "../research/fetch.js";
import type { SearchHit } from "../research/search.js";
import { assertKnown } from "../research/evidence.js";
import {
  bookRightsSchema,
  partialBookRightsSchema,
  readingDecision,
  type BookRights,
  type ReadingDecision,
} from "./rights.js";
import type { Tenant } from "../tenants/loader.js";

/**
 * Book scout — the channel pipeline's first stage (FACTORY.md Phase 4).
 *
 * The LLM *drafts* candidate books (story strength, Burmese fit, existing
 * Burmese edition, rights record, one source per book); zod validates the
 * shape; the composite rank is computed in CODE from the criterion scores
 * (AGENT.md rule 3); the source must have been fetched and verified or the
 * job fails (rule 2 — never invent).
 */

export interface ScoutDeps {
  search?: (topic: string, tenant: Tenant) => Promise<SearchHit[]>;
  fetchPages?: (hits: SearchHit[], topic: string) => Promise<FetchResult>;
}

/** Fixed, documented weights — the rank is a pure function of the scores. */
export const SCOUT_WEIGHTS = {
  storyStrength: 0.4,
  burmeseFit: 0.3,
  existingBurmeseEdition: 0.3,
} as const;

export interface BookScores {
  storyStrength: number;
  burmeseFit: number;
  existingBurmeseEdition: number;
}

/** Composite score 0–10, two decimals, deterministic. */
export function compositeScore(s: BookScores): number {
  const raw =
    s.storyStrength * SCOUT_WEIGHTS.storyStrength +
    s.burmeseFit * SCOUT_WEIGHTS.burmeseFit +
    s.existingBurmeseEdition * SCOUT_WEIGHTS.existingBurmeseEdition;
  return Math.round(raw * 100) / 100;
}

const rawBookSchema = z.object({
  title: z.string().min(1),
  author: z.string().min(1),
  summary: z.string().default(""),
  whyFit: z.string().default(""),
  scores: z.object({
    storyStrength: z.number().min(0).max(10),
    burmeseFit: z.number().min(0).max(10),
    existingBurmeseEdition: z.number().min(0).max(10),
  }),
  rights: partialBookRightsSchema.optional(),
  /** Required: every book ships with exactly one cited source. */
  source: z.object({ title: z.string().default(""), url: z.string().min(1) }),
});

export interface ScoutBook {
  rank: number;
  title: string;
  author: string;
  summary: string;
  whyFit: string;
  scores: BookScores;
  /** Computed in code from `scores` — never taken from the LLM. */
  compositeScore: number;
  rights: BookRights;
  /** Full-reading gate result (code, amendment 2). */
  reading: ReadingDecision;
  source: { title: string; url: string };
}

export interface ScoutReport {
  topic: string;
  language: "en" | "my";
  books: ScoutBook[];
  generatedAt: string;
}

function passagesBlock(
  passages: Array<{ url: string; text: string }>
): string {
  if (!passages.length) return "";
  return `\n\nVerified page passages — the ONLY urls you may cite as a book's source:\n${passages
    .map((p, i) => `${i + 1}. [${p.url}] ${p.text}`)
    .join("\n")}`;
}

/**
 * Scout a topic: search → fetch (capped/cached/robots) → passages →
 * LLM drafts → validate → code ranks → rights gate per book.
 *
 * Nothing verified (search/fetch offline) → empty report: a book without a
 * verified source is never shipped.
 */
export async function runScout(
  topic: string,
  tenant: Tenant,
  deps: ScoutDeps = {}
): Promise<ScoutReport> {
  const language = tenant.channel?.language ?? "en";
  const hits = await (deps.search ?? gatherSearchResults)(topic, tenant);
  const fetched = hits.length
    ? await (deps.fetchPages ?? fetchResearchPages)(hits, topic)
    : emptyFetchResult();
  const verified = new Set(fetched.verifiedUrls);

  if (!fetched.pages.length) {
    console.log(`[scout] "${topic}": nothing verified — shipping no books`);
    return { topic, language, books: [], generatedAt: new Date().toISOString() };
  }

  const channel = tenant.channel;
  const messages: ChatMessage[] = [
    {
      role: "system",
      content: `You are the book scout for a Burmese audiobook channel ("${tenant.brand.name}").
Audience: ${channel?.audience ?? "Burmese listeners"}
Taste — want: ${channel?.taste.want.join("; ") || "n/a"}
Taste — avoid: ${channel?.taste.avoid.join("; ") || "n/a"}

Rank candidate books honestly against that taste. Rules:
- Every book MUST cite ONE of the verified passage urls as its "source" — never a url from memory.
- The rights record must reflect the evidence: never claim "public_domain" without a source that says so; when unsure use "unknown".
- scores are 0-10 per criterion (storyStrength, burmeseFit, existingBurmeseEdition).${passagesBlock(fetched.passages)}`,
    },
    {
      role: "user",
      content: `BOOK SCOUT REQUEST
Scout topic: ${topic}

Return a JSON object:
{ "books": [ {
  "title": string, "author": string,
  "summary": string,              // 1-2 sentences, what the story is
  "whyFit": string,               // why it fits this channel's taste
  "scores": { "storyStrength": 0-10, "burmeseFit": 0-10, "existingBurmeseEdition": 0-10 },
  "rights": { "status": "public_domain"|"in_copyright"|"unknown", "jurisdiction": string,
              "authorDeathYear": number|null,
              "textProvenance": { "kind": "original"|"translation"|"edition"|"unknown", "detail": string },
              "translationStatus": "public_domain"|"in_copyright"|"unknown",
              "sourceUrl": string, "verifiedAt": "YYYY-MM-DD" },
  "source": { "title": string, "url": string }   // a verified passage url
} ] } — 3 to 6 books, best first.`,
    },
  ];

  const raw = await chatJson<{ books?: unknown[] }>(messages, {
    temperature: 0.4,
    maxTokens: 3072,
  });
  const parsed = z.object({ books: z.array(rawBookSchema).min(1) }).safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      `Scout output failed validation: ${parsed.error.issues
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join("; ")}`
    );
  }

  const books: ScoutBook[] = [];
  for (const b of parsed.data.books) {
    // Honesty gate: the cited source must have been retrieved (rule 2).
    assertKnown(b.source.url, verified);
    const rights = bookRightsSchema.parse({
      status: channel?.rights.defaultStatus ?? "unknown",
      ...(b.rights ?? {}),
    });
    if (!rights.sourceUrl) rights.sourceUrl = b.source.url;
    // No verifiedAt → the record never verifies → status ages to unknown
    // in code (conservative default, amendment 2). Never stamped for them.
    books.push({
      rank: 0,
      title: b.title,
      author: b.author,
      summary: b.summary,
      whyFit: b.whyFit,
      scores: b.scores,
      compositeScore: compositeScore(b.scores),
      rights,
      reading: readingDecision(rights, channel),
      source: b.source,
    });
  }

  // Rank in code: score desc, ties broken by title (deterministic).
  books.sort(
    (a, b) => b.compositeScore - a.compositeScore || a.title.localeCompare(b.title)
  );
  books.forEach((b, i) => {
    b.rank = i + 1;
  });

  const fullReading = books.filter((b) => b.reading.allowed).length;
  console.log(
    `[scout] "${topic}": ${books.length} books ranked, ` +
      `${fullReading} full-reading eligible, ${fetched.passages.length} passages read`
  );
  return {
    topic,
    language,
    books,
    generatedAt: new Date().toISOString(),
  };
}
