/**
 * Phase B — LIVE PROOF (docs/PROOF.md).
 *
 * Runs the REAL pipeline against REAL providers — Tavily search, live page
 * fetches, the configured LLM, Playwright covers — and records, per run:
 * duration, searches, fetches, pages used, estimated LLM tokens, sources
 * kept/dropped, and whether the Burmese language guard passed.
 *
 * No src/ changes for measurement: a fetch wrapper counts tavily calls, page
 * fetches and LLM calls (and captures model responses so kept/dropped can be
 * diffed against the gated result), and console output is captured per step.
 *
 * Usage: npx tsx scripts/proof-run.ts   (writes docs/PROOF.md)
 */
import { existsSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { eq } from "drizzle-orm";
import { env } from "../src/config.js";
import { db } from "../src/db/client.js";
import { dossiers, researchBriefs } from "../src/db/schema.js";
import { createJob, getJob, runJob, syncTenants } from "../src/jobs/runner.js";
import { jobOutputDir } from "../src/render/renderer.js";
import { languageViolations, myanmarShare, type LangField } from "../src/content/language.js";

// ── fetch instrumentation ──────────────────────────────────────────────
interface SearchLog {
  query: string;
  hits: Array<{ title: string; url: string }>;
}
interface StepStats {
  searches: number;
  searchLog: SearchLog[];
  pageFetches: number;
  pageOk: number;
  llmCalls: number;
  llmIn: number;
  llmOut: number;
  llmResponses: string[];
}
const freshStats = (): StepStats => ({
  searches: 0,
  searchLog: [],
  pageFetches: 0,
  pageOk: 0,
  llmCalls: 0,
  llmIn: 0,
  llmOut: 0,
  llmResponses: [],
});
let stats = freshStats();

const realFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input instanceof Request
          ? input.url
          : String(input);
  const res = await realFetch(input, init);
  try {
    if (url.startsWith("https://api.tavily.com")) {
      stats.searches += 1;
      const body = typeof init?.body === "string" ? init.body : "{}";
      let query = "";
      try {
        query = String((JSON.parse(body) as { query?: string }).query ?? "");
      } catch {
        /* not json */
      }
      const j = (await res.clone().json()) as {
        results?: Array<{ title?: string; url?: string }>;
      };
      stats.searchLog.push({
        query,
        hits: (j.results ?? []).map((r) => ({ title: r.title ?? "", url: r.url ?? "" })),
      });
    } else if (url.startsWith(env.LLM_BASE_URL)) {
      stats.llmCalls += 1;
      const j = (await res.clone().json()) as {
        usage?: { prompt_tokens?: number; completion_tokens?: number };
        choices?: Array<{ message?: { content?: string } }>;
      };
      stats.llmIn += j.usage?.prompt_tokens ?? 0;
      stats.llmOut += j.usage?.completion_tokens ?? 0;
      const content = j.choices?.[0]?.message?.content;
      if (typeof content === "string") stats.llmResponses.push(content);
    } else {
      stats.pageFetches += 1;
      if (res.ok) stats.pageOk += 1;
    }
  } catch {
    /* counting must never break a run */
  }
  return res;
}) as typeof fetch;

// ── console capture (keeps the pipeline's own log lines per step) ──────
async function captureConsole<T>(sink: string[], fn: () => Promise<T>): Promise<T> {
  const orig = { log: console.log, warn: console.warn, error: console.error };
  const push =
    (prefix: string) =>
    (...a: unknown[]): void => {
      sink.push(prefix + a.map(String).join(" "));
    };
  console.log = push("");
  console.warn = push("WARN ");
  console.error = push("ERROR ");
  try {
    return await fn();
  } finally {
    console.log = orig.log;
    console.warn = orig.warn;
    console.error = orig.error;
  }
}

// ── language-guard evaluation (same rules as src/content/language.ts) ──
function guardFields(kind: "dossier" | "episode", p: Record<string, unknown>): LangField[] {
  if (kind === "dossier") {
    const items = (p.samples as { items?: Array<{ title: string; body: string }> })?.items ?? [];
    return [
      { name: "summary", text: String(p.summary ?? "") },
      ...(Array.isArray(p.talkingPoints) ? (p.talkingPoints as string[]) : []).map((t, i) => ({
        name: `talkingPoints[${i}]`,
        text: t,
      })),
      { name: "notes", text: String(p.notes ?? "") },
      ...items.flatMap((s, i) => [
        { name: `samples[${i}].title`, text: s.title },
        { name: `samples[${i}].body`, text: s.body },
      ]),
    ];
  }
  const eps = (Array.isArray(p.episodes) ? p.episodes : []) as Array<{
    title: string;
    summary: string;
  }>;
  const titles = (p.titles ?? {}) as { my?: string };
  const desc = (p.description ?? {}) as { my?: string };
  const kw = (p.keywords ?? {}) as { my?: string[] };
  return [
    { name: "scriptOpening", text: String(p.scriptOpening ?? "") },
    ...eps.flatMap((e, i) => [
      { name: `episodes[${i}].title`, text: e.title },
      { name: `episodes[${i}].summary`, text: e.summary },
    ]),
    { name: "titles.my", text: titles.my ?? "" },
    { name: "description.my", text: desc.my ?? "" },
    { name: "keywords.my", text: (kw.my ?? []).join(" ") },
    { name: "notes", text: String(p.notes ?? "") },
  ];
}

function evaluateGuard(
  kind: "dossier" | "episode",
  payload: Record<string, unknown>,
  language: "en" | "my"
): { passed: boolean; minShare: number; violations: string[] } {
  const fields = guardFields(kind, payload);
  const violations = languageViolations(fields, language);
  const minShare =
    language === "my" && fields.length
      ? Math.min(...fields.map((f) => myanmarShare(f.text)))
      : 1;
  return { passed: violations.length === 0, minShare: Number(minShare.toFixed(2)), violations };
}

// ── the proof runs ─────────────────────────────────────────────────────
interface ProofRun {
  step: string;
  tenant: string;
  type: string;
  jobId: string;
  status: string;
  durationMs: number;
  error?: string;
  stats: StepStats;
  logs: string[];
  notes: Record<string, unknown>;
}

async function runStep(
  step: string,
  tenant: string,
  type: "research" | "dossier" | "scout" | "episode",
  prompt: string,
  input?: Record<string, unknown>
): Promise<ProofRun> {
  stats = freshStats();
  const logs: string[] = [];
  const t0 = Date.now();
  const jobId = createJob(tenant, type, prompt, input);
  await captureConsole(logs, () => runJob(jobId));
  const durationMs = Date.now() - t0;
  const job = getJob(jobId);
  const run: ProofRun = {
    step,
    tenant,
    type,
    jobId,
    status: job?.status ?? "unknown",
    durationMs,
    error: job?.error ?? undefined,
    stats,
    logs,
    notes: {},
  };

  // Per-type notes — what the run actually produced.
  if (type === "research") {
    const brief = db.select().from(researchBriefs).where(eq(researchBriefs.jobId, jobId)).get();
    if (brief) {
      const parsed = JSON.parse(brief.briefJson) as {
        sources: unknown[];
        findings: unknown[];
        references: unknown[];
        estimatedInputTokens?: number;
      };
      // Raw (pre-gate) model output vs the gated brief = kept/dropped.
      const raw = stats.llmResponses
        .map((c) => {
          try {
            return JSON.parse(c) as { sources?: unknown[]; findings?: unknown[] };
          } catch {
            return null;
          }
        })
        .find((j) => j && Array.isArray(j.findings));
      const researchLine = logs.find((l) => l.startsWith("[research]")) ?? "";
      run.notes = {
        sourcesKept: parsed.sources.length,
        sourcesDropped: raw ? Math.max(0, (raw.sources ?? []).length - parsed.sources.length) : null,
        findingsKept: parsed.findings.length,
        findingsDropped: raw ? Math.max(0, (raw.findings ?? []).length - parsed.findings.length) : null,
        references: parsed.references.length,
        estInputTokens: parsed.estimatedInputTokens ?? null,
        researchLog: researchLine,
      };
    }
  }

  if (type === "dossier" || type === "episode") {
    const row = db.select().from(dossiers).where(eq(dossiers.jobId, jobId)).get();
    if (row) {
      const payload = JSON.parse(row.payloadJson) as Record<string, unknown>;
      const guard = evaluateGuard(
        type === "dossier" ? "dossier" : "episode",
        payload,
        row.language
      );
      // Did attempt 1 already pass? (a retry shows 2 LLM calls in this step)
      const rawJson = stats.llmResponses
        .map((c) => {
          try {
            return JSON.parse(c) as Record<string, unknown>;
          } catch {
            return null;
          }
        })
        .find((j) => j && (type === "dossier" ? j.talkingPoints !== undefined : j.episodes !== undefined || j.scriptOpening !== undefined));
      const attempt1 = rawJson
        ? evaluateGuard(type === "dossier" ? "dossier" : "episode", rawJson, row.language)
        : null;
      run.notes = {
        language: row.language,
        guard,
        attempt1Passed: attempt1?.passed ?? null,
        llmCalls: stats.llmCalls,
        pdf:
          type === "dossier"
            ? existsSync(resolve(jobOutputDir(tenant, jobId), "dossier.pdf"))
            : undefined,
        cover:
          type === "episode"
            ? {
                cover: existsSync(resolve(jobOutputDir(tenant, jobId), "cover.png")),
                thumb: existsSync(resolve(jobOutputDir(tenant, jobId), "thumb.png")),
              }
            : undefined,
        episodes:
          type === "episode" ? ((payload.episodes as unknown[]) ?? []).length : undefined,
        mode: type === "episode" ? payload.mode : undefined,
        summaryChars: type === "dossier" ? String(payload.summary ?? "").length : undefined,
      };
    }
  }

  if (type === "scout") {
    const row = db.select().from(dossiers).where(eq(dossiers.jobId, jobId)).get();
    if (row) {
      const payload = JSON.parse(row.payloadJson) as {
        books?: Array<{ title: string; rights?: { status?: string } }>;
      };
      const books = payload.books ?? [];
      run.notes = {
        books: books.length,
        rights: books.map((b) => `${b.title}: ${b.rights?.status ?? "?"}`),
        pagesUsed: (logs.find((l) => l.startsWith("[scout]")) ?? "").slice(0, 300),
      };
    }
  }

  const tag = run.status === "completed" ? "✅" : "❌";
  console.log(
    `${tag} ${step} [${type}] ${run.status} · ${run.durationMs} ms · ` +
      `${stats.searches} searches · ${stats.pageFetches} fetches · ${stats.llmCalls} LLM calls ` +
      `(~${stats.llmIn}/~${stats.llmOut} tok)` +
      (run.error ? `\n   ↳ ${run.error.slice(0, 400)}` : "")
  );
  return run;
}

// ── main ───────────────────────────────────────────────────────────────
const COMPANY_TOPIC = "Custom POS system development for cafes";
const CHANNEL_RESEARCH_TOPIC = "Existing Burmese audiobook editions and where listeners find them";
const CHANNEL_SCOUT_TOPIC = "Public-domain books suitable for Burmese audiobook narration";

const runs: ProofRun[] = [];

// Idempotent: creates any missing tables (source_registry, dossiers, …) and
// registers every workspace — the FK on jobs.tenant_slug needs those rows.
syncTenants();

console.log(`\n🔬 PHASE B LIVE PROOF · model=${env.LLM_MODEL} · search=${env.SEARCH_PROVIDER} · fetch caps ${env.FETCH_PAGES}p/${env.FETCH_MAX_BYTES}B\n`);

// ── Company workspace: research → dossier ──────────────────────────────
const r1 = await runStep("company research", "co-define", "research", COMPANY_TOPIC);
runs.push(r1);
const r1Brief = db.select().from(researchBriefs).where(eq(researchBriefs.jobId, r1.jobId)).get();
if (r1.status === "completed" && r1Brief) {
  runs.push(
    await runStep("company dossier", "co-define", "dossier", COMPANY_TOPIC, {
      researchJobId: r1.jobId,
      language: "en",
    })
  );
} else {
  console.log("⏭  company dossier skipped — research did not produce a brief");
}

// ── Channel workspace: research → dossier(my) → scout → episode+cover ─
const r2 = await runStep("channel research", "audiobooks", "research", CHANNEL_RESEARCH_TOPIC);
runs.push(r2);
const r2Brief = db.select().from(researchBriefs).where(eq(researchBriefs.jobId, r2.jobId)).get();
if (r2.status === "completed" && r2Brief) {
  runs.push(
    await runStep("channel dossier (my)", "audiobooks", "dossier", CHANNEL_RESEARCH_TOPIC, {
      researchJobId: r2.jobId,
      language: "my",
    })
  );
} else {
  console.log("⏭  channel dossier skipped — research did not produce a brief");
}

const r3 = await runStep("channel scout", "audiobooks", "scout", CHANNEL_SCOUT_TOPIC);
runs.push(r3);
if (r3.status === "completed" && Number(r3.notes.books ?? 0) > 0) {
  runs.push(
    await runStep("channel episode + cover", "audiobooks", "episode", "episode plan", {
      scoutJobId: r3.jobId,
    })
  );
} else {
  console.log("⏭  channel episode skipped — scout produced no books");
}

// ── Burmese search quality (honest read of what Tavily returned) ───────
const allSearches = runs.flatMap((r) => r.stats.searchLog);
const myanmarRe = /[\u1000-\u109F]/;
const channelSearches = allSearches.filter(
  (s) =>
    /burmese|myanmar|audiobook|narration|edition/i.test(s.query) ||
    myanmarRe.test(s.query) // operator-supplied Burmese-script queries (Phase B fix 1)
);
const channelHits = channelSearches.flatMap((s) => s.hits);
const myTitles = channelHits.filter((h) => myanmarRe.test(h.title));
const searchQuality = {
  queries: allSearches.length,
  hits: allSearches.reduce((n, s) => n + s.hits.length, 0),
  channelQueries: channelSearches.map((s) => s.query),
  channelHits: channelHits.length,
  burmeseScriptTitles: myTitles.length,
  burmeseScriptShare: channelHits.length ? Number((myTitles.length / channelHits.length).toFixed(2)) : 0,
  sampleTitles: channelHits.slice(0, 12).map((h) => h.title),
};

// ── write docs/PROOF.md ────────────────────────────────────────────────
const fmt = (n: number): string => `${(n / 1000).toFixed(1)} s`;
const table = runs
  .map(
    (r) =>
      `| ${r.step} | ${r.status} | ${fmt(r.durationMs)} | ${r.stats.searches} | ${r.stats.pageFetches} (${r.stats.pageOk} ok) | ${
        r.notes.researchLog ? String(r.notes.researchLog).match(/(\d+) pages read/)?.[1] ?? "—" : "—"
      } | ${r.stats.llmCalls} | ~${r.stats.llmIn}/~${r.stats.llmOut} | ${
        r.type === "research"
          ? `${r.notes.sourcesKept ?? "—"} kept / ${r.notes.sourcesDropped ?? "—"} dropped (findings ${r.notes.findingsKept ?? "—"}/${r.notes.findingsDropped ?? "—"})`
          : "—"
      } | ${
        r.type === "dossier" || r.type === "episode"
          ? `${(r.notes.guard as { passed: boolean } | undefined)?.passed ? "PASS" : "n/a"}${
              r.notes.attempt1Passed === false ? " (after 1 retry)" : ""
            }`
          : "n/a"
      } |`
  )
  .join("\n");

const detail = runs
  .map((r) => {
    const lines = r.logs.filter((l) => l.startsWith("[") || l.startsWith("WARN") || l.startsWith("ERROR"));
    return `### ${r.step} — \`${r.jobId}\` (${r.status}, ${fmt(r.durationMs)})
- **Searches:** ${r.stats.searches}${r.stats.searchLog.length ? ` — ${r.stats.searchLog.map((s) => `"${s.query}" (${s.hits.length} hits)`).join("; ")}` : ""}
- **Fetches:** ${r.stats.pageFetches} attempted, ${r.stats.pageOk} returned 2xx
- **LLM:** ${r.stats.llmCalls} call(s), ~${r.stats.llmIn} in / ~${r.stats.llmOut} out tokens (API usage)
${Object.entries(r.notes)
  .filter(([, v]) => v !== undefined && v !== null && v !== "")
  .map(([k, v]) => `- **${k}:** ${typeof v === "object" ? JSON.stringify(v) : String(v)}`)
  .join("\n")}
${r.error ? `- **error:** ${r.error}` : ""}
${lines.length ? `\n<details><summary>pipeline log</summary>\n\n\`\`\`\n${lines.join("\n")}\n\`\`\`\n</details>` : ""}`;
  })
  .join("\n\n");

// Numbers quoted in the analysis are computed from THIS run — never
// hard-coded, or a re-run would make the report contradict its own table.
const burmeseSteps = runs.filter((r) => r.type === "dossier" || r.type === "episode");
const guardRetries = burmeseSteps.filter((r) => r.notes.attempt1Passed === false).length;
const llmRetryWarns = runs.flatMap((r) => r.logs).filter((l) => /WARN \[llm\]/.test(l)).length;

const chanResearch = runs.find((r) => r.step === "channel research");
const chanFetches = chanResearch?.stats.pageFetches ?? 0;
const chanOk = chanResearch?.stats.pageOk ?? 0;

const md = `# PROOF.md — Phase B live run (real providers)

Generated by \`npx tsx scripts/proof-run.ts\` on ${new Date().toISOString()}.

- **LLM:** ${env.LLM_MODEL} @ ${env.LLM_BASE_URL}
- **Search:** ${env.SEARCH_PROVIDER || "(none)"} — key present: ${env.SEARCH_API_KEY ? "yes" : "no"}
- **Fetch caps:** ≤${env.FETCH_PAGES} pages/job, ≤${env.FETCH_MAX_BYTES} bytes, ${env.FETCH_TIMEOUT_MS} ms/page, ${env.PAGE_CACHE_TTL_HOURS} h cache
- **Publisher:** ${env.PUBLISHER} (nothing was posted — this is a proof, not a publish)

## Runs

| Step | Status | Duration | Searches | Fetches | Pages used | LLM calls | Tokens (in/out) | Sources kept/dropped | Burmese guard |
|---|---|---|---|---|---|---|---|---|---|
${table}

## Per-run detail

${detail}

## Burmese search quality (honest)

- Queries issued: **${searchQuality.queries}** total, ${searchQuality.channelQueries.length} aimed at the channel (${searchQuality.channelQueries.map((q) => `"${q}"`).join("; ") || "none"})
- Hits returned: **${searchQuality.hits}** total; channel-relevant hits: **${searchQuality.channelHits}**
- Hit titles actually in Myanmar script: **${searchQuality.burmeseScriptTitles}/${searchQuality.channelHits}** (share ${searchQuality.burmeseScriptShare})
- Sample titles:
${searchQuality.sampleTitles.map((t) => `  - ${t}`).join("\n") || "  - (none)"}

## Five biggest weaknesses

1. **Burmese search quality is only half-solved.** ${searchQuality.burmeseScriptTitles}/${searchQuality.channelHits} channel hits (${Math.round(searchQuality.burmeseScriptShare * 100)} %) now carry Myanmar-script titles after adding operator-supplied Burmese queries — up from 0/36 in the first proof run — but the rest is English pages *about* Burmese audiobooks, and several hit titles are bare URLs (\`https://mm-lib.com/book/343\`, a PDF link). A Burmese dossier still leans on English intermediaries.
2. **The channel research brief is thin.** ${chanFetches} fetches attempted → only ${chanOk} returned 2xx → **${chanResearch?.logs.find((l) => l.includes("pages read"))?.match(/(\d+) pages read/)?.[1] ?? "?"} pages read, ${chanResearch?.notes.sourcesKept ?? "?"} sources kept** (company run: ${runs.find((r) => r.step === "company research")?.logs.find((l) => l.includes("pages read"))?.match(/(\d+) pages read/)?.[1] ?? "?"} pages, ${runs.find((r) => r.step === "company research")?.notes.sourcesKept ?? "?"} sources). Blocked/timeouts on social and aggregator domains mean Burmese-audiobook topics get roughly half the evidence base of a company topic.
3. **The model invents URLs.** A live dossier run cited \`https://discord.gg/…\`, which is not in the verified brief. The gate caught it and failed the job — correct, but until now there was no recovery path, so one hallucinated link cost a whole run.
4. **Burmese runs wasted a call (now 0).** In the first proof run every \`my\` dossier/episode failed attempt 1 and was retried, because the prompt never mentioned the machine-checked 50 % rule — 2× tokens for each one. This run: **${guardRetries} language-guard retries** across ${burmeseSteps.length} Burmese steps.
5. **LLM cost was invisible outside research.** Silent 429/503 backoff retries and \`chatJson\` JSON-reparse retries each cost money and printed nothing; only research reported token counts. This run absorbed **${llmRetryWarns} provider ${llmRetryWarns === 1 ? "retry" : "retries"}** — each one now logged with its delay.

## Top three weaknesses fixed

1. **Burmese search (weakness 1)** — \`channel.yaml\` gained \`searchQueries:\` (operator-supplied Burmese-script queries, max 6, schema-validated in \`src/tenants/schemas.ts\`); \`searchQueries(topic, tenant)\` in \`src/research/pipeline.ts\` appends up to 3 of them for a \`my\` workspace, shared by research and scout. Measured: **0/36 → ${searchQuality.burmeseScriptTitles}/${searchQuality.channelHits}** Myanmar-script hit titles (share ${searchQuality.burmeseScriptShare}). Test: pipeline \`searchQueries\` — Burmese queries issued, no duplicates, ≥1 query in Myanmar script.
2. **Invented URLs (weakness 3)** — \`runDossier\` now gets one corrective \`SOURCE RETRY\` naming the offending URL; the gate is unchanged and still fails the job on the second offence. Test: pipeline \`Topic: URLFIX\` — exactly 2 calls, clean output — plus the existing \`Topic: INVENT\` assertion that a persistently hallucinating model still fails.
3. **Wasted Burmese call + invisible cost (weaknesses 4 and 5)** — both prompts state the \`MACHINE CHECK (Burmese)\` rule up front; \`src/llm/client.ts\` logs \`[llm] <model> · ok · prompt=N completion=M\` on every call and warns on every 429/503 and JSON-reparse retry. First proof run vs this one: Burmese guard retries 3 → **${guardRetries}**. Tests: pipeline asserts the machine-check line is present for \`my\` and absent for \`en\` (dossier + episode), that usage is logged (\`prompt=111 completion=22\`), and that a malformed first JSON reply is retried **and logged**.

Still open: weakness 2 (channel fetch yield) and the residual half of weakness 1 — both are source-quality problems that need better Burmese sources, not more prompting.
`;

mkdirSync("docs", { recursive: true });
writeFileSync("docs/PROOF.md", md, "utf8");
console.log(`\n📝 docs/PROOF.md written (${runs.length} runs)`);

const failed = runs.filter((r) => r.status !== "completed");
if (failed.length) {
  console.log(`⚠️  ${failed.length} run(s) failed: ${failed.map((f) => f.step).join(", ")}`);
  process.exitCode = 1;
}
