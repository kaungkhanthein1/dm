import { z } from "zod";
import { chat, chatJson, type ChatMessage } from "../llm/client.js";
import type { Tenant } from "../tenants/loader.js";
import type { Dossier } from "../dossier/pipeline.js";
import type { ResearchBrief } from "../research/pipeline.js";
import { hasQuotedEvidence } from "../research/evidence.js";
import { scoreSocial, scoreWebSnippet, type SeoReport } from "./seo.js";
import { scoreAeo, type AeoReport, type AnswerBlock } from "./aeo.js";
import { scoreGeo, buildJsonLd, type GeoReport } from "./geo.js";
import {
  aggregateSubstance,
  scoreSubstanceParts,
  SUBSTANCE_PASS_SCORE,
  type SubstancePart,
  type SubstanceReport,
} from "./substance.js";
import { validateSpecs, type SpecFailure } from "./specs.js";
import {
  CHANNELS,
  CHAR_LIMITS,
  contentPackageSchema,
  type Channel,
  type RawContent,
} from "./raw.js";

// Re-exported so existing imports keep working.
export { CHANNELS, CHAR_LIMITS };
export type { Channel, RawContent };

export interface ChannelVariant {
  channel: Channel;
  caption: string;
  charLimit: number;
  withinLimit: boolean;
  report: SeoReport;
}

export interface QualityMeta {
  /** The brief or dossier behind the copy has at least one verified source. */
  grounded: boolean;
  /** A targeted repair call ran to fix hard-spec violations. */
  repaired: boolean;
  /** The adaptive editor pass ran and its rewrite was kept. */
  editorApplied: boolean;
  /** Hard specs still failing after repair (should be []). */
  specFailures: string[];
  /** Substance issues still open after the editor pass. */
  substanceIssues: string[];
}

export interface ContentPackage {
  serviceSlug: string;
  channels: ChannelVariant[];
  shortFormScript: string;
  webSnippet: { title: string; metaDescription: string; headings: string[]; body: string };
  seoReport: SeoReport;
  aeoReport: AeoReport;
  geoReport: GeoReport;
  substanceReport: SubstanceReport;
  jsonLd: Record<string, unknown>;
  targetCommunities: ResearchBrief["communities"];
  quality: QualityMeta;
  grounding: { source: "linked" | "auto" | "none"; topic: string; dossierId?: string; note?: string };
  scores: {
    seo: number;
    aeo: number;
    geo: number;
    substance: number;
    total: number;
  };
}

const editorSchema = z.object({
  channelVariants: z.array(
    z.object({ channel: z.enum(CHANNELS), caption: z.string() })
  ),
  body: z.string(),
  answer: z.string(),
});

interface Scored {
  channels: ChannelVariant[];
  seoReport: SeoReport;
  aeoReport: AeoReport;
  geoReport: GeoReport;
  substanceParts: SubstancePart[];
  substanceReport: SubstanceReport;
  avgSocial: number;
}

function scoreAll(data: RawContent, tenant: Tenant): Scored {
  const seen = new Set<string>();
  const channels: ChannelVariant[] = data.channelVariants
    .filter((v) => {
      if (seen.has(v.channel)) return false;
      seen.add(v.channel);
      return true;
    })
    .map((v) => ({
      channel: v.channel,
      caption: v.caption.trim(),
      charLimit: CHAR_LIMITS[v.channel],
      withinLimit: v.caption.trim().length <= CHAR_LIMITS[v.channel],
      report: scoreSocial(v.caption, tenant),
    }));

  const service =
    tenant.services.find((s) => s.slug === data.serviceSlug) ??
    tenant.services[0];

  const seoReport = scoreWebSnippet(data.webSnippet, tenant);
  const aeoReport = scoreAeo(data.answerBlock as AnswerBlock, tenant);
  const combinedText =
    channels.map((c) => c.caption).join("\n") + "\n" + data.webSnippet.body;
  const geoReport = scoreGeo(
    { text: combinedText, hasJsonLd: true },
    tenant,
    service
  );

  const substanceParts = scoreSubstanceParts(
    [
      ...channels.map((c) => ({
        key: c.channel,
        text: c.caption,
        kind: "caption" as const,
      })),
      { key: "web body", text: data.webSnippet.body, kind: "body" as const },
    ],
    tenant
  );

  const avgSocial =
    channels.length > 0
      ? Math.round(
          channels.reduce((a, c) => a + c.report.score, 0) / channels.length
        )
      : 0;

  return {
    channels,
    seoReport,
    aeoReport,
    geoReport,
    substanceParts,
    substanceReport: aggregateSubstance(substanceParts),
    avgSocial,
  };
}

function serviceList(tenant: Tenant): string {
  if (tenant.services.length === 0) {
    return "(none configured — never invent offerings, clients or metrics)";
  }
  return tenant.services
    .map(
      (s) =>
        `- ${s.slug}: ${s.name} — ${s.description.trim()}\n  pains: ${s.painPoints.join("; ")}\n  keywords: ${s.keywordClusters.join(", ")}`
    )
    .join("\n");
}

function proofList(tenant: Tenant): string {
  if (tenant.caseStudies.length === 0) {
    return "(none configured — never invent clients, metrics or testimonials)";
  }
  return tenant.caseStudies
    .map((c) => `- ${c.client}: ${c.summary.trim()} (tech: ${c.tech.join(", ")})`)
    .join("\n");
}

function faqList(tenant: Tenant): string {
  return tenant.seoAeo.buyerQuestions
    .map((q) => `- Q: ${q.question}\n  A: ${q.answer.trim()}`)
    .join("\n");
}

function dossierContext(dossier?: Dossier): string {
  if (!dossier) return "";
  const findings = dossier.findings.slice(0, 10).map((f) => ({
    claim: f.claim,
    confidence: f.confidence,
    singleSource: f.singleSource,
    evidence: f.evidence.slice(0, 3).map((e) => ({ url: e.url, excerpt: e.excerpt })),
  }));
  return `\nDossier grounding (verified findings + talking points — cite only verified claims; flag single-source claims conservatively, never invent facts):\n${JSON.stringify(
    {
      topic: dossier.topic,
      summary: dossier.summary,
      findings,
      talkingPoints: dossier.talkingPoints.slice(0, 10),
    },
    null,
    2
  )}`;
}

function brandContext(tenant: Tenant, research?: ResearchBrief, dossier?: Dossier): string {
  const researchContext = research
    ? `\nResearch brief — use its pain points, angles and (for targetCommunities) ONLY its communities:\n${JSON.stringify(
        {
          painPoints: research.painPoints.slice(0, 8),
          trendingAngles: research.trendingAngles.slice(0, 6),
          keywordClusters: research.keywordClusters,
          communities: research.communities.slice(0, 12),
          outreachAngles: research.outreachAngles.slice(0, 5),
        },
        null,
        2
      )}`
    : "\nNo research brief available: return an EMPTY targetCommunities array — never invent venues.";

  return `You are the content engine for "${tenant.brand.name}".
Description: ${tenant.brand.description}
Voice — tone: ${tenant.brand.voice.tone.join("; ")}
Do: ${tenant.brand.voice.do.join("; ")}
Don't: ${tenant.brand.voice.dont.join("; ")}

Services:
${serviceList(tenant)}

Proof (cite real projects when relevant — never invent clients, metrics or testimonials):
${proofList(tenant)}

SEO primary keywords: ${tenant.seoAeo.primaryKeywords.join(", ")}
Claimable facts — put at least two of these verbatim in the WEB BODY and/or the AEO answer, NEVER as a standalone line inside a social caption, and NEVER as a sentence on its own in the body: weave each fact into a sentence that also carries a concrete detail (a number, a phase, a shipped project):
${tenant.seoAeo.geo.claimableFacts.map((f) => `- ${f}`).join("\n")}
Buyer Q&A library (reuse wording for AEO):
${faqList(tenant)}
${researchContext}${dossierContext(dossier)}`;
}

function rulesBlock(tenant: Tenant): string {
  return `Rules:
- Every caption must be channel-native: LinkedIn = professional story/insight, Facebook = conversational/local, X = punchy ≤280, Threads = casual discussion starter.
- STRUCTURE (mandatory): first line is a hook of 10–200 chars, then a blank line, then 1–3 short body lines separated by blank lines, then a blank line before the CTA. Never return one solid paragraph — every caption needs 3+ line breaks.
- CTA (mandatory): end every caption with an explicit next step using one of: comment, DM, message, book, reply, learn more, visit, get in touch, reach out, let's talk, contact.
- CONCRETE DETAIL (mandatory): every caption and the body must contain things a reader can picture — a number, a shipped project (Mingalar Menu / Apple Things / Ramon Cafe), a tech term, a price, a timeframe, a physical object. No sentence that is only vibes.
- NEVER use: "in today's fast-paced world", "let's face it", "at the end of the day", "take it to the next level", "unlock", "elevate", "empower", "seamless", "synergy", "game-changer", "drive growth", "regain control", or any sentence that restates a claimable fact with no detail around it.
- Never fabricate metrics, clients, or quotes. Proof only from the list above — and cite a real project in at least the body copy and in the AEO answer.
- Claimable facts are allowed in the web body / AEO answer ONLY with a concrete detail attached to the same sentence — a fact restated as its own sentence is boilerplate and will be rejected.
- targetCommunities: copy 4–8 entries from the research brief's communities list, verbatim names. If there is no brief, return [].
- The web snippet body must be 400–1200 words and contain at least one primary keyword phrase verbatim and link to ${tenant.brand.links.website}.`;
}

function jsonShape(tenant: Tenant): string {
  return `Return JSON with EXACTLY this shape:
{
  "serviceSlug": string,            // best-matching service slug from the list
  "channelVariants": [
    { "channel": "linkedin", "caption": string },
    { "channel": "facebook", "caption": string },
    { "channel": "x", "caption": string },
    { "channel": "threads", "caption": string }
  ],
  "shortFormScript": string,        // 20-40s short-form video script (hook, 3 beats, CTA) with [visual] cues
  "webSnippet": {
    "title": string,                // ≤60 chars, keyword-first
    "metaDescription": string,      // 70-160 chars
    "headings": string[],           // 3-5 H2/H3, each ≤70 chars
    "body": string                  // 400-1200 words, includes at least one link to ${tenant.brand.links.website}
  },
  "answerBlock": { "question": string, "answer": string },  // direct AEO answer, 30-110 words, starts with the answer
  "targetCommunities": [
    { "name": string, "platform": string, "url"?: string, "why": string }
  ]  // 4-8 venues, names copied from the research brief only
}`;
}

/** One targeted call that fixes only the listed hard-spec violations. */
async function repairSpecs(
  current: RawContent,
  failures: SpecFailure[],
  tenant: Tenant,
  research: ResearchBrief | undefined
): Promise<RawContent | null> {
  const list = failures.map((f, i) => `${i + 1}. ${f.field}: ${f.problem}`).join("\n");
  const messages: ChatMessage[] = [
    {
      role: "system",
      content: `You are a strict technical editor. You fix a content package so it meets hard specifications, changing nothing else. Return ONLY the corrected JSON object — no commentary, no code fences.\n\n${brandContext(tenant, research)}\n\n${rulesBlock(tenant)}`,
    },
    {
      role: "user",
      content: `REPAIR REQUEST

This package fails these hard specs — fix ALL of them, keep everything else intact:
${list}

Current package:
${JSON.stringify(current)}

${jsonShape(tenant)}`,
    },
  ];
  let lastError: unknown;
  // Best result so far, measured by how many spec failures remain — a repair
  // that returns valid JSON but leaves the original problem (e.g. a 394-word
  // body) is not a repair, and must not be reported as one. Any real progress
  // is kept, even if one failure survives, because shipping a closer package
  // is better than discarding the attempt.
  let best: RawContent | null = null;
  let bestRemaining = failures.length;
  let remainingList = list;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const attemptMessages =
        attempt === 0
          ? messages
          : [
              ...messages,
              {
                role: "user" as const,
                content:
                  "Your previous reply did not fully fix the package. These specs STILL fail:\n" +
                  `${remainingList}\n\n` +
                  "Return the COMPLETE corrected package as one valid JSON object with every spec met.",
              },
            ];
      const raw = await chatJson<RawContent>(attemptMessages, {
        temperature: 0.3,
        maxTokens: 8000,
      });
      const parsed = contentPackageSchema.safeParse(raw);
      if (parsed.success) {
        const remaining = validateSpecs(parsed.data, tenant, research);
        if (remaining.length === 0) return parsed.data;
        remainingList = remaining
          .map((f, i) => `${i + 1}. ${f.field}: ${f.problem}`)
          .join("\n");
        if (remaining.length < bestRemaining) {
          best = parsed.data;
          bestRemaining = remaining.length;
        }
        lastError = new Error(`still failing: ${remainingList}`);
      } else {
        lastError = new Error(
          parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")
        );
      }
    } catch (err) {
      lastError = err;
    }
    console.warn(
      `[content] repair attempt ${attempt + 1} failed:`,
      lastError instanceof Error ? lastError.message : lastError
    );
  }
  // Any strict improvement is kept; no progress → null, so the caller leaves
  // `repaired` false and reports the surviving failures truthfully.
  return bestRemaining < failures.length ? best : null;
}

/**
 * Targeted fix for a short/over-long web body. Re-emitting the whole package
 * to fix one field makes the model compress that field to fit everything else
 * (bodies landed at ~320 words against a 400 minimum, run after run), so ask
 * for the body alone and splice it in.
 */
async function repairBody(
  current: RawContent,
  tenant: Tenant,
  research: ResearchBrief | undefined
): Promise<string | null> {
  const now = current.webSnippet.body.split(/\s+/).filter(Boolean).length;
  const messages: ChatMessage[] = [
    {
      role: "system",
      content:
        `You rewrite a single web page body for ${tenant.brand.name}. Return ONLY the body text — no commentary, no code fences, no heading wrapper.\n\n` +
        `${brandContext(tenant, research)}\n\n${rulesBlock(tenant)}`,
    },
    {
      role: "user",
      content:
        `This body is ${now} words and must be 400–1200 words. Rewrite it to land in that range ` +
        `(aim for ~500), keeping its topic, primary keyword and at least one ` +
        `link to ${tenant.brand.links.website}.\n\n---\n${current.webSnippet.body}`,
    },
  ];
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const text = (await chat(messages, { temperature: 0.4, maxTokens: 4000 })).trim();
      const count = text.split(/\s+/).filter(Boolean).length;
      if (count >= 400 && count <= 1200 && text.includes("http")) return text;
    } catch (err) {
      console.warn(
        `[content] body repair attempt ${attempt + 1} failed:`,
        err instanceof Error ? err.message : err
      );
    }
  }
  return null;
}

/**
 * Adaptive editor pass — only runs when deterministic substance checks
 * flag weak parts. Rewrites exactly those parts, then we keep the result
 * only if it actually scores better and does not break hard specs.
 */
async function editorPass(
  current: RawContent,
  weak: SubstancePart[],
  tenant: Tenant,
  research: ResearchBrief | undefined
): Promise<RawContent | null> {
  const issues = weak
    .map((p) => p.report.issues.map((i) => `- ${p.key}: ${i}`).join("\n"))
    .join("\n");
  const messages: ChatMessage[] = [
    {
      role: "system",
      content: `You are a harsh copy editor for "${tenant.brand.name}". You rewrite weak marketing copy so every sentence carries concrete detail. You never add claims, numbers, clients or metrics that are not in the source material. Return ONLY the JSON object requested — no commentary, no code fences.\n\n${brandContext(tenant, research)}\n\n${rulesBlock(tenant)}`,
    },
    {
      role: "user",
      content: `EDITOR PASS

Deterministic checks found these problems in the current draft:
${issues}

Rewrite ONLY the parts listed below; leave everything else byte-identical.
- channelVariants: replace the captions for: ${weak.filter((p) => p.key !== "web body").map((p) => p.key).join(", ") || "none"}
- body: ${weak.some((p) => p.key === "web body") ? "rewrite the web body (keep 400–1200 words, keep the link)" : "keep the current body verbatim"}
- answer: keep the current AEO answer verbatim

Current draft:
${JSON.stringify(current)}

Return JSON with EXACTLY this shape:
{
  "channelVariants": [{ "channel": "linkedin", "caption": string }, { "channel": "facebook", "caption": string }, { "channel": "x", "caption": string }, { "channel": "threads", "caption": string }],
  "body": string,
  "answer": string
}`,
    },
  ];
  try {
    const raw = await chatJson<z.infer<typeof editorSchema>>(messages, {
      temperature: 0.4,
      maxTokens: 5000,
    });
    const parsed = editorSchema.safeParse(raw);
    if (!parsed.success) {
      if (process.env.DEBUG_QUALITY)
        console.log("[editor] schema failed:", JSON.stringify(parsed.error.issues.slice(0, 5)));
      return null;
    }

    const merged: RawContent = {
      ...current,
      channelVariants: parsed.data.channelVariants.map((v) => ({
        channel: v.channel,
        caption: v.caption,
      })),
      webSnippet: { ...current.webSnippet, body: parsed.data.body },
      answerBlock: { ...current.answerBlock, answer: parsed.data.answer },
    };
    // The editor must not break hard specs or lose channels.
    const newFailures = validateSpecs(merged, tenant, research);
    if (newFailures.length > 0) {
      if (process.env.DEBUG_QUALITY)
        console.log("[editor] merged fails specs:", newFailures);
      return null;
    }
    if (new Set(merged.channelVariants.map((c) => c.channel)).size < CHANNELS.length) {
      if (process.env.DEBUG_QUALITY) console.log("[editor] channel count too low");
      return null;
    }
    return merged;
  } catch (err) {
    console.warn("[content] editor call failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

/** Keep only communities that exist in the brief (belt and braces). */
function enforceCommunities(
  data: RawContent,
  research: ResearchBrief | undefined
): RawContent["targetCommunities"] {
  if (!research) return [];
  const brief = new Map(
    research.communities.map((c) => [c.name.toLowerCase().trim(), c])
  );
  const kept = data.targetCommunities.filter((c) =>
    brief.has(c.name.toLowerCase().trim())
  );
  if (kept.length >= 3) return kept;
  // Top up from the brief so downstream formatting is never empty.
  const used = new Set(kept.map((c) => c.name.toLowerCase().trim()));
  for (const c of research.communities) {
    if (kept.length >= Math.min(6, research.communities.length)) break;
    if (!used.has(c.name.toLowerCase().trim())) {
      kept.push(c);
      used.add(c.name.toLowerCase().trim());
    }
  }
  return kept;
}

export interface CreateOptions {
  /** Where the research brief came from (runner decides). */
  source?: "linked" | "auto" | "none";
  /** Optional verified dossier whose findings + talking points ground the copy. */
  dossier?: Dossier;
  /** Optional dossier id for provenance in grounding metadata. */
  dossierId?: string;
}

/**
 * Content + SEO/AEO/GEO engine with a three-stage quality loop:
 *   1. draft (one LLM call)
 *   2. hard-spec repair (only if specs fail) — word counts, structure, channels
 *   3. substance score → adaptive editor pass (only if a part is weak)
 * Deterministic scorers measure form; substance.ts measures whether the
 * copy actually says anything.
 */
export async function runCreate(
  brief: string,
  tenant: Tenant,
  research?: ResearchBrief,
  opts: CreateOptions = {}
): Promise<ContentPackage> {
  const messages: ChatMessage[] = [
    {
      role: "system",
      content: `${brandContext(tenant, research, opts.dossier)}\n\n${rulesBlock(tenant)}`,
    },
    {
      role: "user",
      content: `Create a content package for this brief:
"""
${brief}
"""

${jsonShape(tenant)}`,
    },
  ];

  // The model occasionally returns valid JSON with fields omitted (it stops
  // early rather than malformed). chatJson only retries on unparseable
  // output, so ask once more naming exactly what was missing.
  let raw = await chatJson<RawContent>(messages, {
    temperature: 0.7,
    maxTokens: 6000,
  });
  let parsed = contentPackageSchema.safeParse(raw);
  if (!parsed.success) {
    const missing = parsed.error.issues.map((i) => i.path.join("."));
    raw = await chatJson<RawContent>(
      [
        ...messages,
        {
          role: "assistant",
          content: JSON.stringify(raw).slice(0, 4000),
        },
        {
          role: "user",
          content:
            `Your reply omitted required field(s): ${missing.join(", ")}. ` +
            `Return the COMPLETE JSON object again with every field present ` +
            `(channelVariants, webSnippet, answerBlock, targetCommunities, scores). No commentary.`,
        },
      ],
      { temperature: 0.3, maxTokens: 8000 }
    );
    parsed = contentPackageSchema.safeParse(raw);
  }
  if (!parsed.success) {
    throw new Error(
      `Content output failed validation: ${parsed.error.issues
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join("; ")}`
    );
  }
  let data = parsed.data;

  // ── Stage 2: hard specs ─────────────────────────────────────────────
  let repaired = false;
  const beforeRepair = validateSpecs(data, tenant, research);
  if (beforeRepair.length > 0) {
    const fixed = await repairSpecs(data, beforeRepair, tenant, research);
    if (fixed) {
      data = fixed;
      repaired = true;
    }
  }
  // A short body survives the whole-package repair because re-emitting four
  // captions squeezes it — fix that field on its own.
  if (validateSpecs(data, tenant, research).some((f) => f.field === "webSnippet.body")) {
    const body = await repairBody(data, tenant, research);
    if (body) {
      data = { ...data, webSnippet: { ...data.webSnippet, body } };
      repaired = true;
    }
  }
  const specFailures = validateSpecs(data, tenant, research)
    .map((f) => `${f.field}: ${f.problem}`);

  // ── Stage 3: substance → adaptive editor ────────────────────────────
  let scored = scoreAll(data, tenant);
  let editorApplied = false;
  const weak = scored.substanceParts.filter(
    (p) => p.report.score < SUBSTANCE_PASS_SCORE
  );
  if (process.env.DEBUG_QUALITY) {
    console.log("[content] specFailures:", specFailures);
    console.log(
      "[content] substance:",
      scored.substanceParts.map((p) => `${p.key}=${p.report.score}`).join(" ")
    );
  }
  if (weak.length > 0 && specFailures.length === 0) {
    const edited = await editorPass(data, weak, tenant, research);
    if (edited) {
      const editedScored = scoreAll(edited, tenant);
      // Keep the rewrite only if it genuinely improved the weak parts.
      const before = weak.reduce((a, p) => a + p.report.score, 0) / weak.length;
      const after =
        weak
          .map((p) =>
            editedScored.substanceParts.find((q) => q.key === p.key)?.report.score ?? 0
          )
          .reduce((a, b) => a + b, 0) / weak.length;
      if (after > before) {
        data = edited;
        scored = editedScored;
        editorApplied = true;
      } else if (process.env.DEBUG_QUALITY) {
        console.log("[content] editor did not improve:", { before, after });
      }
    } else if (process.env.DEBUG_QUALITY) {
      console.log("[content] editor returned null");
    }
  }

  const service =
    tenant.services.find((s) => s.slug === data.serviceSlug) ??
    tenant.services[0];
  if (!service) {
    throw new Error(
      `Tenant "${tenant.slug}" has no offerings (services.yaml missing or empty) — /create needs at least one`
    );
  }

  const targetCommunities = enforceCommunities(data, research);
  const substanceReport = scored.substanceReport;
  const remainingIssues = [
    ...specFailures.map((s) => `spec: ${s}`),
    ...substanceReport.issues.map((s) => `substance: ${s}`),
  ];

  // Substance carries real weight: vague copy cannot score high overall.
  const total = Math.round(
    0.4 * substanceReport.score +
      0.6 *
        ((scored.avgSocial + scored.seoReport.score + scored.aeoReport.score + scored.geoReport.score) / 4)
  );

  return {
    serviceSlug: service.slug,
    channels: scored.channels,
    shortFormScript: data.shortFormScript,
    webSnippet: data.webSnippet,
    seoReport: scored.seoReport,
    aeoReport: scored.aeoReport,
    geoReport: scored.geoReport,
    substanceReport,
    jsonLd: buildJsonLd(tenant, service),
    targetCommunities,
    quality: {
      grounded: hasQuotedEvidence(research) || hasQuotedEvidence(opts.dossier),
      repaired,
      editorApplied,
      specFailures,
      substanceIssues: substanceReport.issues,
    },
    grounding: {
      source: opts.source ?? (research || opts.dossier ? "linked" : "none"),
      topic: opts.dossier?.topic ?? research?.topic ?? "",
      ...(opts.dossierId ? { dossierId: opts.dossierId } : {}),
      ...(research?.sourceNote ? { note: research.sourceNote } : {}),
    },
    scores: {
      seo: scored.seoReport.score,
      aeo: scored.aeoReport.score,
      geo: scored.geoReport.score,
      substance: substanceReport.score,
      total,
    },
  };
}
