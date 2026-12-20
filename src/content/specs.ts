import type { Tenant } from "../tenants/loader.js";
import type { ResearchBrief } from "../research/pipeline.js";
import { CHANNELS, CHAR_LIMITS, type RawContent } from "./raw.js";

export interface SpecFailure {
  field: string;
  problem: string;
}

const CTA_RE =
  /\b(comment|dm|book|schedule|try|start|reply|link|learn more|tell us|message|talk|contact|reach out|get in touch|visit|upgrade)\b/i;

function words(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

/**
 * Hard, checkable specs from the prompt — the things an LLM happily
 * requests and then quietly ignores (400-word bodies, 3-line captions,
 * missing channels). Returns exact, targeted failures so the repair call
 * can fix only what is broken.
 */
export function validateSpecs(
  data: RawContent,
  tenant: Tenant,
  research?: ResearchBrief
): SpecFailure[] {
  const f: SpecFailure[] = [];

  // ── channels ────────────────────────────────────────────────────────
  const seen = new Set<string>();
  for (const v of data.channelVariants) {
    if (seen.has(v.channel)) {
      f.push({ field: `channelVariants.${v.channel}`, problem: "duplicated channel" });
      continue;
    }
    seen.add(v.channel);
    const caption = v.caption.trim();
    const limit = CHAR_LIMITS[v.channel];

    if (caption.length > limit) {
      f.push({
        field: `channelVariants.${v.channel}`,
        problem: `${caption.length} chars exceeds ${v.channel} limit of ${limit}`,
      });
    }
    const lines = caption.split("\n").filter((l) => l.trim());
    if (lines.length < 3) {
      f.push({
        field: `channelVariants.${v.channel}`,
        problem: `only ${lines.length} non-empty line(s) — needs hook line, body line(s) and CTA line (3+)`,
      });
    }
    const hook = (lines[0] ?? "").trim();
    if (hook.length < 10 || hook.length > 200) {
      f.push({
        field: `channelVariants.${v.channel}`,
        problem: `hook line is ${hook.length} chars (must be 10–200)`,
      });
    }
    if (!CTA_RE.test(caption)) {
      f.push({
        field: `channelVariants.${v.channel}`,
        problem: "no explicit call to action (comment / DM / book / reply / …)",
      });
    }
  }
  for (const ch of CHANNELS) {
    if (!seen.has(ch)) {
      f.push({ field: "channelVariants", problem: `missing channel "${ch}"` });
    }
  }

  // ── web snippet ─────────────────────────────────────────────────────
  const title = data.webSnippet.title.trim();
  if (title.length < 20 || title.length > 60) {
    f.push({
      field: "webSnippet.title",
      problem: `${title.length} chars (must be 20–60)`,
    });
  }
  const meta = data.webSnippet.metaDescription.trim();
  if (meta.length < 70 || meta.length > 160) {
    f.push({
      field: "webSnippet.metaDescription",
      problem: `${meta.length} chars (must be 70–160)`,
    });
  }
  if (data.webSnippet.headings.length < 3 || data.webSnippet.headings.length > 5) {
    f.push({
      field: "webSnippet.headings",
      problem: `${data.webSnippet.headings.length} headings (must be 3–5)`,
    });
  }
  for (const [i, h] of data.webSnippet.headings.entries()) {
    if (h.length > 70) {
      f.push({ field: `webSnippet.headings[${i}]`, problem: `${h.length} chars (≤70)` });
    }
  }
  const bodyWords = words(data.webSnippet.body);
  if (bodyWords < 400 || bodyWords > 1200) {
    f.push({
      field: "webSnippet.body",
      problem: `${bodyWords} words (must be 400–1200)`,
    });
  }
  if (!data.webSnippet.body.includes("http")) {
    f.push({
      field: "webSnippet.body",
      problem: "no link — body must link to the brand site or a proof source",
    });
  }

  // ── AEO answer ──────────────────────────────────────────────────────
  const answerWords = words(data.answerBlock.answer);
  if (answerWords < 30 || answerWords > 110) {
    f.push({
      field: "answerBlock.answer",
      problem: `${answerWords} words (must be 30–110)`,
    });
  }
  if (!data.answerBlock.question.trim().endsWith("?")) {
    f.push({ field: "answerBlock.question", problem: "must be phrased as a question" });
  }

  // ── short-form script ───────────────────────────────────────────────
  const script = data.shortFormScript;
  if (!/\bhook\b/i.test(script) || !/\bcta\b/i.test(script)) {
    f.push({
      field: "shortFormScript",
      problem: "must contain an explicit Hook and CTA",
    });
  }

  // ── grounding: communities may only come from the research brief ────
  if (research) {
    const briefNames = new Set(
      research.communities.map((c) => c.name.toLowerCase().trim())
    );
    const invented = data.targetCommunities.filter(
      (c) => !briefNames.has(c.name.toLowerCase().trim())
    );
    for (const c of invented) {
      f.push({
        field: "targetCommunities",
        problem: `"${c.name}" is not in the research brief — communities must be copied from the brief, never invented`,
      });
    }
    // Can't demand 3 from a brief that only lists 1.
    const needed = Math.min(3, research.communities.length);
    if (data.targetCommunities.length < needed) {
      f.push({
        field: "targetCommunities",
        problem: `${data.targetCommunities.length} communities (need ≥${needed} copied from the brief)`,
      });
    }
  }

  return f;
}
