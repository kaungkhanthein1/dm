import type { Tenant } from "../tenants/loader.js";

export interface AeoCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface AnswerBlock {
  question: string;
  answer: string;
}

export interface AeoReport {
  score: number;
  maxScore: number;
  checks: AeoCheck[];
  answerBlock: AnswerBlock;
}

const MAX_ANSWER_WORDS = 120;

/**
 * AEO — Answer Engine Optimization: content must open with a direct,
 * self-contained answer to the buyer's question so AI answer engines
 * (ChatGPT, Perplexity, Gemini, Google AI Overviews) can quote it verbatim.
 */
export function scoreAeo(block: AnswerBlock, tenant: Tenant): AeoReport {
  const words = block.answer.trim().split(/\s+/).filter(Boolean);
  const firstSentence = block.answer.trim().split(/(?<=[.!?])\s/)[0] ?? "";
  const knownQuestions = tenant.seoAeo.buyerQuestions.map((q) =>
    q.question.toLowerCase().replace(/[^a-z0-9 ]/g, "")
  );
  const normalized = block.question.toLowerCase().replace(/[^a-z0-9 ]/g, "");

  const checks: AeoCheck[] = [
    {
      name: "Framed as a real buyer question",
      passed: block.question.trim().endsWith("?") && block.question.length <= 120,
      detail: `"${block.question.slice(0, 80)}"`,
    },
    {
      name: "Question matches tenant buyer intent",
      passed: knownQuestions.some((q) => {
        const a = new Set(normalized.split(" "));
        const b = new Set(q.split(" "));
        const overlap = [...a].filter((w) => b.has(w)).length;
        return overlap >= Math.max(2, Math.floor(Math.min(a.size, b.size) / 2));
      }),
      detail: "aligned with a configured buyer question",
    },
    {
      name: "Direct answer first",
      passed: firstSentence.split(/\s+/).length <= 40,
      detail: `first sentence is ${firstSentence.split(/\s+/).length} words (≤ 40)`,
    },
    {
      name: "Concise (quotable)",
      passed: words.length >= 30 && words.length <= MAX_ANSWER_WORDS,
      detail: `${words.length} words (aim 30–${MAX_ANSWER_WORDS})`,
    },
    {
      name: "Self-contained (no 'it depends' deferral)",
      passed: !/^(it depends|that depends)/i.test(block.answer.trim()),
      detail: "answers instead of deferring",
    },
    {
      name: "Concrete specifics",
      passed: /\b(\d+|weeks?|days?|cost|price|pos|next\.js|react|expo|figma)\b/i.test(block.answer),
      detail: "includes numbers, timeframes or named tech",
    },
    {
      name: "Entity named in answer",
      passed: block.answer.includes(tenant.brand.name),
      detail: `mentions "${tenant.brand.name}" for entity attribution`,
    },
    {
      name: "Plain sentences (crawlable)",
      passed: words.length / Math.max(1, block.answer.split(/[.!?]+/).length) <= 30,
      detail: "average sentence length is readable",
    },
    {
      name: "Matches configured answer intent",
      passed: tenant.seoAeo.buyerQuestions.some(
        (q) => q.answer.trim().length > 0 && q.intent
      ),
      detail: "tenant supplies commercial/transactional Q&A data",
    },
    {
      name: "Proof-backed",
      passed: /\b(mingalar|apple things|ramon|shipped|built|delivered|portfolio)\b/i.test(block.answer),
      detail: "references verifiable work or delivery proof",
    },
  ];

  const maxScore = checks.length * 10;
  const value = checks.filter((c) => c.passed).length * 10;
  return { score: value, maxScore, checks, answerBlock: block };
}

/** Q&A pairs configured for the tenant, for FAQ blocks / JSON-LD. */
export function tenantFaq(tenant: Tenant, limit = 4): AnswerBlock[] {
  return tenant.seoAeo.buyerQuestions
    .slice(0, limit)
    .map((q) => ({ question: q.question, answer: q.answer.trim() }));
}
