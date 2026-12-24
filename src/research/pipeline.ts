import { z } from "zod";
import { chat, chatJson, type ChatMessage } from "../llm/client.js";
import { webSearch, searchEnabled, type SearchHit } from "./search.js";
import {
  fetchResearchPages,
  emptyFetchResult,
  estimateTokens,
  type FetchResult,
} from "./fetch.js";
import { gateFindings, gateSources, hasQuotedEvidence, type RawFinding } from "./evidence.js";
import { rankReferences, touchSource, domainOf, type Reference } from "./registry.js";
import type { Tenant } from "../tenants/loader.js";

const findingSchema = z.object({
  claim: z.string(),
  evidence: z
    .array(z.object({ url: z.string(), excerpt: z.string() }))
    .default([]),
  confidence: z.enum(["high", "medium", "low"]).default("medium"),
  /** Recomputed in code by gateFindings() — never trusted from the LLM. */
  singleSource: z.boolean().default(false),
});

export const researchBriefSchema = z.object({
  topic: z.string(),
  objective: z.string(),
  painPoints: z.array(z.string()),
  trendingAngles: z.array(z.string()),
  keywordClusters: z.array(
    z.object({
      cluster: z.string(),
      keywords: z.array(z.string()),
    })
  ),
  communities: z.array(
    z.object({
      name: z.string(),
      platform: z.string(),
      url: z.string().optional(),
      why: z.string(),
    })
  ),
  outreachAngles: z.array(z.string()),
  contentIdeas: z.array(z.string()),
  sources: z.array(z.object({ title: z.string(), url: z.string() })).default([]),
  /** Claim-level evidence — gated against verified fetches (Phase 2). */
  findings: z.array(findingSchema).default([]),
  /** Ranked references — computed in code from cited, verified URLs. */
  references: z
    .array(
      z.object({
        rank: z.number(),
        url: z.string(),
        title: z.string(),
        domain: z.string(),
        tier: z.string(),
        authorityScore: z.number(),
        why: z.string(),
      })
    )
    .default([]),
  /** Why sources are missing or incomplete. Set in code, never by the LLM. */
  sourceNote: z.string().optional(),
  /** Estimated input tokens for this research job (cost visibility). */
  estimatedInputTokens: z.number().optional(),
});

export type ResearchBrief = z.infer<typeof researchBriefSchema>;

/** Injection points for offline tests (defaults = real search + fetch). */
export interface ResearchDeps {
  search?: (topic: string, tenant: Tenant, failures?: string[]) => Promise<SearchHit[]>;
  fetchPages?: (hits: SearchHit[], topic: string) => Promise<FetchResult>;
}

/** Which tenant service a topic most likely maps to (LLM decides). */
async function pickService(topic: string, tenant: Tenant): Promise<string> {
  if (tenant.services.length === 0) return ""; // no offerings — nothing to pick
  const names = tenant.services.map((s) => `${s.slug}: ${s.name}`).join("\n");
  const messages: ChatMessage[] = [
    {
      role: "system",
      content:
        `You match a research topic to the closest service line of "${tenant.brand.name}". ` +
        "Reply with ONLY the slug, no explanation.",
    },
    { role: "user", content: `Services:\n${names}\n\nTopic: ${topic}` },
  ];
  const slug = (await chat(messages, { temperature: 0 })).trim();
  return tenant.services.some((s) => s.slug === slug)
    ? slug
    : (tenant.services[0]?.slug ?? "");
}

/**
 * Query plan for a topic (pure, Phase B): the English topic variants the
 * factory has always issued, plus up to 3 operator-supplied Burmese-script
 * queries from `channel.yaml` — without them a `my` workspace searched only
 * in English and got 0/36 Myanmar-script hits back.
 */
export function searchQueries(topic: string, tenant: Tenant): string[] {
  const service = tenant.services.find((s) =>
    topic.toLowerCase().includes(s.name.toLowerCase().split(" ")[0] ?? "")
  );
  const base = [
    topic,
    `${topic} pain points challenges`,
    `${topic} community forum group discussion`,
    service ? `${service.name} trends ${new Date().getFullYear()}` : "",
  ].filter(Boolean);
  const extra = (tenant.channel?.searchQueries ?? []).slice(0, 3);
  return [...new Set([...base, ...extra])];
}

/**
 * Search for a topic: capped queries, deduped hits (shared with scout).
 * The reason of every failed query is added to `failures`.
 */
export async function gatherSearchResults(
  topic: string,
  tenant: Tenant,
  failures: string[] = []
): Promise<SearchHit[]> {
  if (!searchEnabled()) return [];
  const queries = searchQueries(topic, tenant);

  const results = await Promise.all(queries.map((q) => webSearch(q, 6, (reason) => failures.push(reason))));
  // De-dupe by URL, keep order of relevance.
  const seen = new Set<string>();
  const flat: SearchHit[] = [];
  for (const hit of results.flat()) {
    if (!seen.has(hit.url)) {
      seen.add(hit.url);
      flat.push(hit);
    }
  }
  return flat.slice(0, 18);
}

/** Plain-language reason a brief has no sources, or may be missing some. */
function sourceNoteFor(
  grounded: boolean,
  failures: string[],
  hits: number,
  pagesRead: number,
  searchOff: boolean
): string | undefined {
  const failed = `${failures.length} web search${failures.length === 1 ? "" : "es"} failed (${[
    ...new Set(failures),
  ].join("; ")})`;
  if (grounded) return failures.length ? `${failed}, so some sources may be missing.` : undefined;
  if (searchOff) return "Web search is not set up.";
  if (failures.length) return `${failed}.`;
  if (!hits) return "Web search returned no results.";
  if (!pagesRead) return `None of the ${hits} pages found could be read.`;
  return "Pages were read, but nothing in the brief could be traced to them.";
}

/**
 * Research module: pain points, trending angles, keyword clusters,
 * high-signal communities — now grounded in *read pages*:
 *
 *   search → fetch (capped/cached/robots) → top passages → LLM →
 *   verification gates → registry + ranked references.
 *
 * The LLM may only cite URLs that were retrieved and verified; anything
 * else fails the job (never pad, never invent — AGENT.md rule 2).
 */
export async function runResearch(
  topic: string,
  tenant: Tenant,
  deps: ResearchDeps = {}
): Promise<ResearchBrief> {
  const failures: string[] = [];
  const [serviceSlug, hits] = await Promise.all([
    pickService(topic, tenant),
    (deps.search ?? gatherSearchResults)(topic, tenant, failures),
  ]);
  const service = tenant.services.find((s) => s.slug === serviceSlug);

  // ── Fetch stage (pre-LLM): read the pages, extract top passages ──────
  const fetched: FetchResult = hits.length
    ? await (deps.fetchPages ?? fetchResearchPages)(hits, topic)
    : emptyFetchResult();
  const verified = new Set(fetched.verifiedUrls);

  // Every fetched page enters the source registry (seen, not yet cited).
  for (const page of fetched.pages) {
    const domain = domainOf(page.finalUrl) ?? domainOf(page.url);
    if (domain) touchSource(tenant.slug, domain, { cited: false });
  }

  const blocked = tenant.sources.blocked.length
    ? `\nBlocked domains (never cite): ${tenant.sources.blocked.join(", ")}`
    : "";
  const passageBlock = fetched.passages.length
    ? `\n\nVerified page passages — the ONLY urls you may cite in "sources" and "findings" (cite the url the passage came from):\n${fetched.passages
        .map((p, i) => `${i + 1}. [${p.url}] ${p.text}`)
        .join("\n")}`
    : "\n\n(No verified pages were read — return EMPTY \"sources\" and \"findings\" arrays. Never cite from memory.)";

  const messages: ChatMessage[] = [
    {
      role: "system",
      content: `You are a senior growth researcher for "${tenant.brand.name}".
Description: ${tenant.brand.description}
Relevant service: ${service ? `${service.name} — ${service.description}` : "general"}
Known pains for this service: ${service?.painPoints.join("; ") ?? "n/a"}
Existing keyword clusters: ${service?.keywordClusters.join("; ") ?? "n/a"}
${tenant.seoAeo.primaryKeywords.length ? `SEO keywords: ${tenant.seoAeo.primaryKeywords.join(", ")}` : ""}${blocked}

Produce a research brief a content creator can act on immediately.
Be specific: real communities (Reddit, Facebook Groups, Slack/Discord, LinkedIn Groups, Indie Hackers, Hacker News, niche forums), real keyword phrases, no generic filler like "social media".
Every claim in "findings" must quote an excerpt from the passages above; a claim you cannot back with a passage is not included.${passageBlock}`,
    },
    {
      role: "user",
      content: `Research topic: ${topic}

Return a JSON object with EXACTLY this shape:
{
  "topic": string,
  "objective": string,                          // 1-2 sentences: what this brief enables
  "painPoints": string[],                       // 6-10, the decision-maker's own words
  "trendingAngles": string[],                   // 5-7 timely content hooks
  "keywordClusters": [{ "cluster": string, "keywords": string[] }],  // 4-6 clusters, 4-6 keywords each
  "communities": [{ "name": string, "platform": string, "url"?: string, "why": string }],  // 8-12 high-signal venues
  "outreachAngles": string[],                   // 5-7 ways to open conversations there
  "contentIdeas": string[],                     // 5-7 post/article ideas mapped to the angles
  "sources": [{ "title": string, "url": string }],   // ONLY urls from the verified list above
  "findings": [{ "claim": string, "confidence": "high"|"medium"|"low", "evidence": [{ "url": string, "excerpt": string }] }]  // 3-6 claims; evidence excerpts quoted from the passage at that url
}`,
    },
  ];

  const raw = await chatJson(messages, { temperature: 0.6, maxTokens: 4096 });
  const parsed = researchBriefSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      `Research output failed validation: ${parsed.error.issues
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join("; ")}`
    );
  }
  const brief = parsed.data;

  // ── Verification gates: only retrieved URLs + verbatim excerpts survive ─
  gateSources(brief, verified);
  const pageTextByUrl = new Map<string, string>();
  for (const p of fetched.passages) {
    const prev = pageTextByUrl.get(p.url);
    pageTextByUrl.set(p.url, prev ? `${prev}\n${p.text}` : p.text);
  }
  brief.findings = gateFindings(
    brief.findings as RawFinding[],
    verified,
    pageTextByUrl
  );

  // ── Registry + ranked references (deterministic, code-computed) ──────
  const cited: Array<{ url: string; title?: string }> = [
    ...brief.sources.map((s) => ({ url: s.url, title: s.title })),
    ...brief.findings.flatMap((f) => f.evidence.map((e) => ({ url: e.url }))),
  ];
  const citedDomains = new Set<string>();
  for (const c of cited) {
    const domain = domainOf(c.url);
    if (domain && !citedDomains.has(domain)) {
      citedDomains.add(domain);
      touchSource(tenant.slug, domain, { cited: true });
    }
  }
  brief.references = rankReferences(tenant.slug, cited);

  brief.sourceNote = sourceNoteFor(
    hasQuotedEvidence(brief),
    failures,
    hits.length,
    fetched.pages.length,
    !deps.search && !searchEnabled()
  );

  // ── Cost visibility: report estimated tokens for this job ────────────
  brief.estimatedInputTokens = estimateTokens(
    messages.map((m) => m.content).join("\n")
  );
  console.log(
    `[research] "${topic}": ${fetched.pages.length} pages read` +
      ` (${fetched.cacheHits} cached, ${fetched.skipped.length} skipped),` +
      ` ${fetched.passages.length} passages, ~${brief.estimatedInputTokens} input tokens,` +
      ` ${brief.sources.length} sources + ${brief.findings.length} findings verified`
  );

  return brief;
}
