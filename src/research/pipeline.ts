import { z } from "zod";
import { chat, chatJson, type ChatMessage } from "../llm/client.js";
import { webSearch, searchEnabled, type SearchHit } from "./search.js";
import type { Tenant } from "../tenants/loader.js";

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
});

export type ResearchBrief = z.infer<typeof researchBriefSchema>;

/** Which tenant service a topic most likely maps to (LLM decides). */
async function pickService(topic: string, tenant: Tenant): Promise<string> {
  const names = tenant.services.map((s) => `${s.slug}: ${s.name}`).join("\n");
  const messages: ChatMessage[] = [
    {
      role: "system",
      content:
        "You match a research topic to the closest service line of an agency. " +
        "Reply with ONLY the slug, no explanation.",
    },
    { role: "user", content: `Services:\n${names}\n\nTopic: ${topic}` },
  ];
  const slug = (await chat(messages, { temperature: 0 })).trim();
  return tenant.services.some((s) => s.slug === slug)
    ? slug
    : (tenant.services[0]?.slug ?? "");
}

async function gatherSearchResults(
  topic: string,
  tenant: Tenant
): Promise<SearchHit[]> {
  if (!searchEnabled()) return [];
  const service = tenant.services.find((s) =>
    topic.toLowerCase().includes(s.name.toLowerCase().split(" ")[0] ?? "")
  );
  const queries = [
    topic,
    `${topic} pain points challenges`,
    `${topic} community forum group discussion`,
    service ? `${service.name} trends ${new Date().getFullYear()}` : "",
  ].filter(Boolean);

  const results = await Promise.all(
    [...new Set(queries)].map((q) => webSearch(q, 6))
  );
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

/**
 * Research module: pain points, trending angles, keyword clusters, and
 * high-signal communities where target decision-makers gather.
 */
export async function runResearch(
  topic: string,
  tenant: Tenant
): Promise<ResearchBrief> {
  const [serviceSlug, hits] = await Promise.all([
    pickService(topic, tenant),
    gatherSearchResults(topic, tenant),
  ]);
  const service = tenant.services.find((s) => s.slug === serviceSlug);

  const evidence = hits.length
    ? `\n\nLive web search results (use these to ground communities, trends and angles — cite their URLs in "sources"):\n${hits
        .map((h, i) => `${i + 1}. ${h.title} — ${h.url}\n   ${h.snippet.slice(0, 300)}`)
        .join("\n")}`
    : "\n\n(No live search configured — rely on your own knowledge and say so implicitly by not citing sources.)";

  const messages: ChatMessage[] = [
    {
      role: "system",
      content: `You are a senior growth researcher for "${tenant.brand.name}", a software & product agency.
${tenant.brand.name}: ${tenant.brand.description}
Relevant service: ${service ? `${service.name} — ${service.description}` : "general"}
Known pains for this service: ${service?.painPoints.join("; ") ?? "n/a"}
Existing keyword clusters: ${service?.keywordClusters.join("; ") ?? "n/a"}
${tenant.seoAeo.primaryKeywords.length ? `SEO keywords: ${tenant.seoAeo.primaryKeywords.join(", ")}` : ""}

Produce a research brief a content creator can act on immediately.
Be specific: real communities (Reddit, Facebook Groups, Slack/Discord, LinkedIn Groups, Indie Hackers, Hacker News, niche forums), real keyword phrases, no generic filler like "social media".${evidence}`,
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
  "sources": [{ "title": string, "url": string }]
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
  return parsed.data;
}
