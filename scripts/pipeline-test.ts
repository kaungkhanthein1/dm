/**
 * Pipeline integration test with a MOCK OpenAI-compatible server.
 * Verifies: LLM client → zod validation → hard-spec repair → adaptive
 * editor pass → substance scoring → job state machine → handler delivery,
 * without any external API keys.
 *
 * Run: npx tsx scripts/pipeline-test.ts
 */
import "./smoke-env.js";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { strict as assert } from "node:assert";

// ── Mock LLM server ────────────────────────────────────────────────────
const RESEARCH_JSON = {
  topic: "custom POS for cafes",
  objective: "Enable a LinkedIn campaign targeting cafe owners.",
  painPoints: ["terminal fees", "slow staff training", "no reporting"],
  trendingAngles: ["QR ordering adoption", "offline-first POS"],
  keywordClusters: [
    { cluster: "pos", keywords: ["custom pos system", "pos for cafe"] },
    { cluster: "ordering", keywords: ["qr ordering system"] },
  ],
  communities: [
    { name: "r/restaurateur", platform: "Reddit", url: "https://reddit.com/r/restaurateur", why: "owners discuss tooling" },
    { name: "r/smallbusiness", platform: "Reddit", url: "https://reddit.com/r/smallbusiness", why: "owners compare costs" },
    { name: "Cafe Owners Club", platform: "Facebook", why: "local owners share vendor pain" },
    { name: "Hospitality Tech Network", platform: "LinkedIn", why: "operators evaluating POS" },
  ],
  outreachAngles: ["share a phased build breakdown"],
  contentIdeas: ["Mingalar Menu case study"],
  sources: [{ title: "Co-define", url: "https://co-define.vercel.app" }],
};

// A body that passes substance (concrete, varied sentences) — used from the
// repair stage onward, so only the captions are weak when the editor fires.
const BODY_SENTENCES = [
  "A custom POS for a cafe usually starts with the two things that lose money first: ordering and payments.",
  "Co-define built Mingalar Menu on Next.js with PostgreSQL, and it ships as a Docker image so staging matches production.",
  "Phase 1 covers QR scan, menu browsing and checkout — the part that removes paper menus from the counter.",
  "Phase 2 adds the order dashboard: live tickets, refunds and a daily sales rollup a manager can read in 10 seconds.",
  "Phase 3 brings inventory counts, supplier reports and a CSV export your accountant already knows how to open.",
  "Each phase is scoped fixed, so the timeline and the price are agreed before anyone writes code.",
  "Cafe owners typically see the first phase live in 2-3 weeks, not two quarters.",
  "Hardware stays boring on purpose: any thermal printer or cash drawer with a documented API will do.",
  "See the full portfolio at https://co-define.vercel.app and reply with your floor plan if you want a phased quote.",
  "Training a new barista on the till takes about 10 minutes because the screen shows one order at a time.",
  "Offline mode keeps taking orders when the wifi drops, then syncs tickets the moment the connection returns.",
  "Every build ends with a handover doc, a Loom walkthrough and a 2-week warranty window for fixes.",
];
const GOOD_BODY = [...BODY_SENTENCES, ...BODY_SENTENCES].join("\n\n");

const WEB_SNIPPET = {
  title: "Custom POS System Development for Cafes | Co-define",
  metaDescription:
    "Co-define builds custom POS and QR ordering systems for cafes — fixed-scope phases, PostgreSQL-backed, live in weeks. See our POS portfolio.",
  headings: [
    "Why cafes outgrow off-the-shelf POS",
    "How a custom POS ships in phases",
    "QR ordering with payments",
    "What Co-define delivers",
  ],
  body: GOOD_BODY,
};

const ANSWER_BLOCK = {
  question: "How much does it cost to build a custom POS system for a cafe?",
  answer:
    "A custom POS for a cafe usually lands in the low five figures for a focused MVP. Co-define scopes it in fixed phases — ordering, payments, reporting — so you start with what your shop needs now and add modules later. Our Mingalar Menu project shipped QR ordering, live menu management and an order dashboard on Next.js and PostgreSQL, and that same phased approach applies to any cafe build.",
};

// ── Stage 1 draft: spec violations AND vague copy ──────────────────────
const DRAFT_JSON = {
  serviceSlug: "pos-saas-solutions",
  channelVariants: [
    {
      channel: "linkedin",
      caption:
        "In today's fast-paced world, running a cafe means wearing too many hats.\n\nOur team empowers operators to unlock their potential and take their business to the next level with seamless solutions built around your workflow.\n\nReach out to learn more about what we can do for you.",
    },
    {
      channel: "facebook",
      caption:
        "Cafe owners are always looking for ways to improve the customer experience. We help businesses streamline their operations with innovative, best-in-class tools. Get in touch today to find out more!",
    },
    {
      channel: "x",
      caption:
        "Cafes deserve better tools. We deliver innovative solutions that streamline operations. DM us to learn more!",
    },
    {
      channel: "threads",
      caption:
        "What's the biggest struggle running a cafe? We think operations should be seamless. Tell us your thoughts!",
    },
  ],
  shortFormScript:
    "[visual: cafe counter] Hook: your POS shouldn't cost more than your rent.\nCTA: comment POS for the build breakdown.",
  webSnippet: { ...WEB_SNIPPET, body: "A POS helps cafes run better." },
  answerBlock: ANSWER_BLOCK,
  targetCommunities: [
    { name: "Invented Founders Hub", platform: "Slack", why: "made up" },
  ],
};

// ── Stage 2 repair: every hard spec met, captions still vague ──────────
const VAGUE_LINKEDIN =
  "In today's fast-paced world, running a cafe means wearing too many hats.\n\nOur team empowers operators to unlock their potential and take their business to the next level with seamless solutions built around your workflow.\n\nReach out to learn more about what we can do for you.";
const VAGUE_FACEBOOK =
  "Cafe owners are always looking for ways to improve the customer experience.\n\nWe help businesses streamline their operations with innovative, best-in-class tools.\n\nGet in touch today to find out more!";
const VAGUE_X =
  "Cafes deserve better tools.\n\nWe deliver innovative solutions that streamline operations.\n\nDM us to learn more!";
const VAGUE_THREADS =
  "What's the biggest struggle running a cafe?\n\nWe think operations should be seamless.\n\nTell us your thoughts!";

const REPAIRED_JSON = {
  ...DRAFT_JSON,
  channelVariants: [
    { channel: "linkedin", caption: VAGUE_LINKEDIN },
    { channel: "facebook", caption: VAGUE_FACEBOOK },
    { channel: "x", caption: VAGUE_X },
    { channel: "threads", caption: VAGUE_THREADS },
  ],
  webSnippet: WEB_SNIPPET,
  targetCommunities: RESEARCH_JSON.communities
    .slice(0, 4)
    .map(({ name, platform, url, why }) => ({ name, platform, url, why })),
};

// ── Stage 3 editor: concrete captions, everything else untouched ───────
const EDITED_JSON = {
  ...REPAIRED_JSON,
  body: GOOD_BODY,
  answer: ANSWER_BLOCK.answer,
  channelVariants: [
    {
      channel: "linkedin",
      caption:
        "Paper menus lose orders every lunch rush — we saw it at three cafes before building Mingalar Menu.\n\nWe ship QR ordering on Next.js + PostgreSQL: scan, browse, order, all in one dashboard.\n\nComment POS for the phased build breakdown.",
    },
    {
      channel: "facebook",
      caption:
        "Paper menus lose orders every lunch rush — we counted it at three cafes before building Mingalar Menu.\n\nQR scan to order, live menu updates, one dashboard for tickets and refunds — shipped on Next.js + PostgreSQL.\n\nDrop a comment with your current setup and I'll send the phased build breakdown.",
    },
    {
      channel: "x",
      caption:
        "Paper menus lose orders every lunch rush.\n\nWe shipped QR ordering for cafes on Next.js + PostgreSQL — scan, order, one dashboard.\n\nReply POS for the phased build breakdown.",
    },
    {
      channel: "threads",
      caption:
        "Cafe owners: what does your POS still make you do by hand?\n\nWe built Mingalar Menu on Next.js + PostgreSQL so QR orders land in one dashboard, not three apps.\n\nComment POS and I'll share how we scope the phases.",
    },
  ],
};

let llmCalls = 0;
const calls: string[] = [];

// ── Mock web pages for the fetch stage (same server) ───────────────────
// Two hostnames (127.0.0.1 + localhost) → two independent domains for
// the corroboration rules, while both hit this one listener.
const pageHtml = (which: string): string => {
  const title =
    which === "/page-a" ? "Custom POS cost for cafes" : "Cafe ordering systems compared";
  return `<!doctype html><html><head><title>${title}</title>
<style>.tracker{display:none}</style></head><body>
<nav>Home Menu About Contact</nav>
<p>A custom POS for a cafe usually starts with ordering and payments, the two parts that lose money first when they are slow.</p>
<p>Cafe owners compare custom POS cost against off-the-shelf terminals before signing any yearly contract with a vendor.</p>
<p>Ordering screens, kitchen tickets and reporting all sit inside the same custom POS system once the cafe outgrows tablets.</p>
<p>Payment fees, hardware and installation shape the total cost of a custom POS for any cafe with more than one counter.</p>
<p>Offline mode keeps the custom POS taking orders during a wifi drop, which matters in cafes with thick walls and old routers.</p>
<script>window.tracker="should never appear in passages"</script>
</body></html>`;
};

const makeResearchJson = (origin: string): Record<string, unknown> => ({
  ...RESEARCH_JSON,
  sources: [{ title: "Custom POS cost for cafes", url: `${origin}/page-a` }],
  findings: [
    {
      claim: "Ordering and payments scope drives custom POS cost for cafes",
      confidence: "high",
      evidence: [
        { url: `${origin}/page-a`, excerpt: "Payment fees, hardware and installation shape the total cost of a custom POS for any cafe with more than one counter." },
        { url: `http://localhost:${(server.address() as AddressInfo).port}/page-b`, excerpt: "Cafe owners compare custom POS cost against off-the-shelf terminals before signing any yearly contract with a vendor." },
      ],
    },
    {
      claim: "Offline mode matters when cafe wifi drops",
      confidence: "medium",
      evidence: [
        { url: `${origin}/page-a`, excerpt: "Offline mode keeps the custom POS taking orders during a wifi drop, which matters in cafes with thick walls and old routers." },
      ],
    },
    {
      claim: "Dropped: this claim carries no evidence at all",
      confidence: "low",
      evidence: [],
    },
  ],
});

// What an obedient-but-fabricating model returns: a URL nobody fetched.
const INVENTED_JSON = {
  ...RESEARCH_JSON,
  sources: [{ title: "Totally real study", url: "https://invented.example.org/fake-study" }],
  findings: [
    {
      claim: "Invented claim",
      confidence: "high",
      evidence: [{ url: "https://invented.example.org/fake-study", excerpt: "made up" }],
    },
  ],
};

// ── Dossier narratives (Phase 3) — no URLs: gates check that too ───────
const DOSSIER_JSON_EN = {
  summary:
    "Cafe POS cost is driven by ordering and payments scope, not by the licence fee. Offline mode and phased delivery are the two angles that land with owners. One finding rests on a single source, so corroborate it before presenting.",
  talkingPoints: [
    "Lead with the offline-mode angle: wifi drops mid-rush and orders still land.",
    "Phased builds beat big-bang POS replacements for multi-counter cafes.",
    "Payment fees and hardware shape total cost more than the software licence.",
    "Compare against off-the-shelf terminals before quoting a yearly contract.",
    "Single-source claim flagged in notes — verify before the stage.",
  ],
  notes:
    "The offline-mode claim comes from one domain only. Freshness window: pages read today.",
  samples: {
    items: [
      {
        title: "LinkedIn post",
        body: "Paper menus lose orders every lunch rush. We ship phased POS builds — QR ordering first, dashboard second, inventory third.",
      },
      {
        title: "Outreach opener",
        body: "Noticed you run three counters — how much of your POS spend is fees versus hardware? Happy to share a phased breakdown.",
      },
    ],
  },
};

const DOSSIER_JSON_MY = {
  summary:
    "မြန်မာနားဆင်သူများအတွက် စာအုပ်အသံဖြင့်ဖတ်ခြင်းသည် ဇာတ်လမ်းအားကောင်းခြင်းနှင့် မြန်မာစာနှင့်ကိုက်ညီခြင်းကို အဓိကထားသည်။ အခွင့်အရေးရှိသောစာအုပ်များကို အရင်းအမြစ်ဖြင့်စစ်ဆေးပြီးမှ ရွေးချယ်ရမည်။",
  talkingPoints: [
    "ပုံပြင်အားကောင်းပြီး နားထောင်ရလွယ်သောစာအုပ်များကို ဦးစားပေးရမည်။",
    "ဘာသာပြန်ခြင်းအတွက် အခွင့်အရေးကို အမြဲစစ်ဆေးရမည်။",
    "လက်ရှိမြန်မာထုတ်ဝေမှုရှိ/မရှိကို တိုင်းတာရမည်။",
  ],
  notes:
    "စကားပြောစဉ်တွင် ဘာသာစကားပြောင်းလဲမှုကို ရှောင်ကြဉ်ပါ။ ဇာတ်လမ်းအကျဉ်းကို နားဆင်သူများအတွက်ရှင်းလင်းစွာဖော်ပြပါ။",
  samples: {
    items: [
      {
        title: "ဇာတ်လမ်းအကျဉ်း",
        body: "ဒီစာအုပ်ဟာ မြို့ငယ်လေးတစ်ခုမှာနေထိုင်တဲ့လူငယ်တစ်ယောက်ရဲ့ခရီးစဉ်ကို အသံဖြင့်ဖတ်ပြပေးမယ့်အကြောင်းဖြစ်ပါတယ်။",
      },
    ],
  },
};

// The model fabricates a link the brief never verified.
const DOSSIER_INVENT_JSON = {
  ...DOSSIER_JSON_EN,
  summary: "Full details at https://evil.example.org/leak for anyone interested.",
};

const server = createServer((req, res) => {
  const path = (req.url ?? "/").split("?")[0]!;
  // Web endpoints for the research fetch stage.
  if (path === "/robots.txt") {
    res.setHeader("content-type", "text/plain");
    res.end("User-agent: *\nDisallow: /private/\n");
    return;
  }
  if (path === "/page-a" || path === "/page-b") {
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.end(pageHtml(path));
    return;
  }
  if (path === "/private/secret") {
    res.setHeader("content-type", "text/html");
    res.end("<html><body><p>robots said no</p></body></html>");
    return;
  }
  if (path === "/dead") {
    res.statusCode = 404;
    res.end("not found");
    return;
  }
  if (path === "/file.pdf") {
    res.setHeader("content-type", "application/pdf");
    res.end("%PDF-1.4 mock");
    return;
  }

  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    llmCalls++;
    const parsed = JSON.parse(body) as {
      messages: Array<{ content: string }>;
      response_format?: { type: string };
    };
    const system = parsed.messages[0]?.content ?? "";
    const user = parsed.messages[parsed.messages.length - 1]?.content ?? "";

    res.setHeader("content-type", "application/json");
    const reply = (content: string) =>
      res.end(JSON.stringify({ choices: [{ message: { content } }] }));

    if (system.includes("match a research topic")) {
      calls.push("service-pick");
      reply("pos-saas-solutions"); // plain-text service pick
    } else if (system.includes("Classify the operator's message")) {
      calls.push("intent");
      reply(JSON.stringify({ intent: "chat", reply: "Short reply from the mock." }));
    } else if (user.includes("Research topic: INVENT")) {
      calls.push("research-invent");
      reply(JSON.stringify(INVENTED_JSON));
    } else if (user.includes("Research topic")) {
      calls.push("research");
      reply(JSON.stringify(makeResearchJson(`http://127.0.0.1:${port}`)));
    } else if (user.includes("DOSSIER REQUEST") && user.includes("Topic: INVENT")) {
      calls.push("dossier-invent");
      reply(JSON.stringify(DOSSIER_INVENT_JSON));
    } else if (user.includes("DOSSIER REQUEST")) {
      calls.push("dossier");
      reply(
        JSON.stringify(user.includes("Language: my") ? DOSSIER_JSON_MY : DOSSIER_JSON_EN)
      );
    } else if (user.includes("REPAIR REQUEST")) {
      calls.push("repair");
      reply(JSON.stringify(REPAIRED_JSON));
    } else if (user.includes("EDITOR PASS")) {
      calls.push("editor");
      reply(JSON.stringify(EDITED_JSON));
    } else if (user.includes("Create a content package")) {
      calls.push("draft");
      reply(JSON.stringify(DRAFT_JSON));
    } else {
      res.statusCode = 500;
      res.end(JSON.stringify({ error: "unexpected prompt shape" }));
    }
  });
});

await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const port = (server.address() as AddressInfo).port;
process.env.LLM_BASE_URL = `http://127.0.0.1:${port}/v1`;
process.env.LLM_API_KEY = "mock";
process.env.SEARCH_PROVIDER = "";
process.env.SEARCH_API_KEY = "";
// Isolated page cache so fetch-stage tests never touch data/cache.
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
const pageCacheDir = mkdtempSync(join(tmpdir(), "dm-page-cache-"));
process.env.PAGE_CACHE_DIR = pageCacheDir;

const results: string[] = [];
const ok = (s: string, d = "") => results.push(`✅ ${s}${d ? ` — ${d}` : ""}`);

try {
  // ── Research pipeline ────────────────────────────────────────────────
  const { runResearch } = await import("../src/research/pipeline.js");
  const { runCreate } = await import("../src/content/copywriter.js");
  const { loadTenant } = await import("../src/tenants/loader.js");
  const runner = await import("../src/jobs/runner.js");
  const { SUBSTANCE_PASS_SCORE } = await import("../src/content/substance.js");

  const tenant = loadTenant("co-define");
  const brief = await runResearch("custom POS for cafes", tenant);
  assert.equal(brief.topic, "custom POS for cafes");
  assert.ok(brief.communities.length >= 3);
  assert.ok(brief.keywordClusters.length >= 1);
  // Offline (no search/fetch): nothing was verified, so nothing may be cited.
  assert.equal(brief.sources.length, 0, "offline run strips unverifiable sources");
  assert.equal(brief.findings.length, 0, "offline run ships no findings");
  assert.equal(brief.references.length, 0, "offline run ships no references");
  ok("research pipeline (mock LLM)", `${llmCalls} LLM call(s), ${brief.communities.length} communities`);

  // ── Phase 2: fetch stage → passages → verification gates → registry ──
  runner.syncTenants(); // initDb + tenant rows (source_registry FK)
  const fetchMod = await import("../src/research/fetch.js");
  const regMod = await import("../src/research/registry.js");
  const evMod = await import("../src/research/evidence.js");

  // Unit: robots parsing — our groups only (`*` / dm-agent).
  assert.deepEqual(fetchMod.parseRobots("User-agent: *\nDisallow: /private/\n"), ["/private/"]);
  assert.deepEqual(fetchMod.parseRobots("User-agent: otherbot\nDisallow: /\n"), []);
  // Unit: HTML → text strips scripts and nav.
  const extracted = fetchMod.htmlToText(pageHtml("/page-a"));
  assert.ok(!extracted.text.includes("should never appear"), "script content stripped");
  assert.ok(!extracted.text.includes("Home Menu About"), "nav content stripped");
  assert.equal(extracted.title, "Custom POS cost for cafes");
  // Unit: deterministic scoring (never LLM-assigned).
  const policy = tenant.sources;
  assert.equal(
    regMod.scoreSource({ domain: "example.gov", tierIndex: 0, trusted: false, blocked: false, ageDays: 0, maxAgeDays: 730, timesUsed: 0 }),
    70,
    "primary tier + gov bonus"
  );
  assert.equal(
    regMod.scoreSource({ domain: "spam.example", tierIndex: -1, trusted: false, blocked: true, ageDays: 0, maxAgeDays: 730, timesUsed: 0 }),
    0,
    "blocked domains score 0"
  );
  const fresh = regMod.scoreSource({ domain: "a.example", tierIndex: -1, trusted: false, blocked: false, ageDays: 1, maxAgeDays: 730, timesUsed: 0 });
  const stale = regMod.scoreSource({ domain: "a.example", tierIndex: -1, trusted: false, blocked: false, ageDays: 900, maxAgeDays: 730, timesUsed: 0 });
  assert.equal(stale, fresh - 15, "freshness penalty is a fixed −15");
  assert.equal(
    regMod.scoreSource({ domain: "a.example", tierIndex: -1, trusted: false, blocked: false, ageDays: null, maxAgeDays: 730, timesUsed: 99 }),
    35,
    "usage bonus caps at +10"
  );
  assert.equal(regMod.tierIndex("co-define.vercel.app", policy), 0, "first-party = primary");
  assert.equal(regMod.tierIndex("nextjs.org", policy), 1, "policy secondary tier");
  assert.equal(regMod.tierIndex("unknown.example", policy), -1, "unlisted stays -1");
  assert.ok(evMod.clipExcerpt(Array.from({ length: 40 }, (_, i) => `w${i}`).join(" ")).split(/\s+/).length <= 25, "excerpt clipped to <25 words");

  // Fetch stage: two verified pages, three honest skips, capped passages.
  const origin = `http://127.0.0.1:${port}`;
  const searchHits = [
    { title: "Custom POS cost for cafes", url: `${origin}/page-a`, snippet: "custom POS cost" },
    { title: "Cafe ordering systems compared", url: `http://localhost:${port}/page-b`, snippet: "ordering systems" },
    { title: "Secret", url: `${origin}/private/secret`, snippet: "" },
    { title: "Dead", url: `${origin}/dead`, snippet: "" },
    { title: "PDF", url: `${origin}/file.pdf`, snippet: "" },
  ];
  const firstFetch = await fetchMod.fetchResearchPages(searchHits, "custom POS for cafes");
  assert.equal(firstFetch.pages.length, 2, "only 2xx HTML pages count");
  assert.equal(firstFetch.fetchedCount, 4, "dead + pdf fetched then rejected; robots page never fetched");
  const reasons = firstFetch.skipped.map((s) => s.reason);
  assert.ok(reasons.includes("robots-disallow"), `robots honored: ${reasons.join(",")}`);
  assert.ok(reasons.includes("http-404"), "dead URL filtered");
  assert.ok(reasons.includes("not-html"), "non-HTML filtered");
  assert.ok(firstFetch.passages.length > 0 && firstFetch.passages.length <= 30, "job passage cap");
  const perPage = firstFetch.passages.filter((p) => p.url.endsWith("/page-a")).length;
  assert.ok(perPage > 0 && perPage <= 5, `per-page passage cap (got ${perPage})`);
  assert.ok(firstFetch.passages.every((p) => !p.text.includes("should never appear")), "passages never contain script text");
  assert.ok(firstFetch.verifiedUrls.includes(`${origin}/page-a`), "page-a verified");
  assert.ok(firstFetch.verifiedUrls.includes(`http://localhost:${port}/page-b`), "page-b verified (second domain)");
  const cachedFetch = await fetchMod.fetchResearchPages(searchHits, "custom POS for cafes");
  assert.equal(cachedFetch.cacheHits, 2, "second run served verified pages from cache");
  assert.equal(cachedFetch.fetchedCount, 2, "only the uncacheable failures (404, pdf) refetch");

  // Full pipeline with the fetch stage wired in (offline deps).
  const researchDeps = { search: async () => searchHits };
  const brief2 = await runResearch("custom POS for cafes", tenant, researchDeps);
  assert.equal(brief2.sources.length, 1, "only cited, verified sources survive");
  assert.equal(brief2.findings.length, 2, "claim without evidence dropped");
  const twoDomain = brief2.findings.find((f) => f.claim.startsWith("Ordering and payments"));
  const oneDomain = brief2.findings.find((f) => f.claim.startsWith("Offline mode"));
  assert.equal(twoDomain?.singleSource, false, "two domains → not single source");
  assert.equal(oneDomain?.singleSource, true, "one domain → labelled single source");
  assert.ok(
    brief2.findings.every((f) => f.evidence.every((e) => e.excerpt.split(/\s+/).length <= 25)),
    "every evidence excerpt is <25 words"
  );
  assert.equal(brief2.references.length, 2, "ranked references for every cited URL");
  assert.deepEqual(brief2.references.map((r) => r.rank), [1, 2], "ranks are 1-based, ordered");
  assert.ok(
    brief2.references.every((r) => r.why.length > 10 && r.domain.length > 0),
    "every reference carries a one-line why-trusted"
  );
  assert.ok((brief2.estimatedInputTokens ?? 0) > 500, "estimated tokens reported");

  const { db: regDb } = await import("../src/db/client.js");
  const { sourceRegistry } = await import("../src/db/schema.js");
  const regRows = regDb.select().from(sourceRegistry).all().filter((r) => r.tenantSlug === "co-define");
  const rowA = regRows.find((r) => r.domain === "127.0.0.1");
  const rowB = regRows.find((r) => r.domain === "localhost");
  assert.ok(rowA && rowB, "source registry rows created for cited domains");
  assert.ok((rowA?.timesUsed ?? 0) >= 1 && (rowB?.timesUsed ?? 0) >= 1, "citations counted");
  assert.equal(rowA?.tier, "unlisted", "domain outside policy tiers is unlisted");
  assert.ok((rowA?.authorityScore ?? 0) > 0 && (rowA?.authorityScore ?? 0) <= 100, "score in 0..100");

  // Invention gate: a URL that was never fetched fails the job.
  await assert.rejects(
    () => runResearch("INVENT sources for POS", tenant, researchDeps),
    /invented a source/,
    "LLM-cited unknown URL must fail, not render"
  );
  ok(
    "fetch → passages → gates → registry",
    `${firstFetch.pages.length} pages · ${firstFetch.passages.length} passages · ${brief2.findings.length} findings (1 single-source) · ${brief2.references.length} ranked refs · ~${brief2.estimatedInputTokens} tokens · invention gate holds`
  );

  // ── Phase 3: dossiers (narrative language + citation gates) ──────────
  const { runDossier, assertNoInventedUrls, verifiedUrlsOf } = await import(
    "../src/dossier/pipeline.js"
  );

  const dEn = await runDossier({ topic: brief2.topic, brief: brief2, tenant, language: "en" });
  assert.equal(dEn.language, "en");
  assert.equal(dEn.samples.kind, "company", "company workspace gets posts/outreach samples");
  assert.equal(dEn.findings.length, brief2.findings.length, "findings carried from the gated brief");
  assert.deepEqual(dEn.references.map((r) => r.rank), [1, 2], "ranked references carried over");
  assert.ok(dEn.talkingPoints.length >= 3 && dEn.summary.length > 50, "narrative sections present");
  assert.ok(dEn.samples.items.length >= 2, "ready-to-use samples present");

  // Gate unit: any narrative URL outside the verified brief fails.
  assert.throws(
    () =>
      assertNoInventedUrls(
        { ...dEn, summary: "see https://evil.example.org/x" },
        verifiedUrlsOf(brief2)
      ),
    /invented a source/,
    "narrative invention rejected"
  );
  // And through the real LLM path: fabricated link → job fails, not renders.
  await assert.rejects(
    () => runDossier({ topic: "INVENT dossier", brief: brief2, tenant, language: "en" }),
    /invented a source/,
    "dossier with an unverified URL must fail"
  );

  // Channel workspace: Burmese narrative, channel samples.
  const chTenant = loadTenant("audiobooks");
  const dMy = await runDossier({ topic: brief2.topic, brief: brief2, tenant: chTenant, language: "my" });
  assert.equal(dMy.language, "my");
  assert.equal(dMy.samples.kind, "channel", "channel workspace gets episode/script samples");
  assert.ok(/[\u1000-\u109F]/.test(dMy.summary), "Burmese narrative is written in Burmese");
  assert.ok(
    dMy.talkingPoints.every((t) => /[\u1000-\u109F]/.test(t)),
    "talking points in Burmese too"
  );
  ok(
    "dossier pipeline",
    `en company + my channel · ${dEn.findings.length} findings carried · ${dEn.samples.items.length}/${dMy.samples.items.length} samples · invention gate holds`
  );

  // ── Content pipeline: draft → repair → editor ────────────────────────
  calls.length = 0;
  const pkg = await runCreate("LinkedIn post about POS for cafes", tenant, brief);
  assert.equal(pkg.serviceSlug, "pos-saas-solutions");
  assert.equal(pkg.channels.length, 4);
  assert.ok(pkg.channels.every((c) => c.withinLimit));
  assert.ok(pkg.scores.seo > 0 && pkg.scores.aeo > 0 && pkg.scores.geo > 0);

  // Stage 2: hard specs enforced by a targeted repair call.
  assert.deepEqual(
    pkg.quality.specFailures,
    [],
    `spec failures after repair: ${pkg.quality.specFailures.join("; ")}`
  );
  assert.equal(pkg.quality.repaired, true, "repair call should have run");
  assert.ok(calls.includes("repair"), `expected a repair call, got: ${calls.join(",")}`);

  // Stage 3: vague captions detected deterministically, then edited.
  assert.equal(pkg.quality.editorApplied, true, "editor pass should have run");
  assert.ok(calls.includes("editor"), `expected an editor call, got: ${calls.join(",")}`);
  assert.ok(
    pkg.scores.substance >= SUBSTANCE_PASS_SCORE,
    `post-edit substance ${pkg.scores.substance}/100 must be ≥ ${SUBSTANCE_PASS_SCORE} (issues: ${pkg.quality.substanceIssues.join(" | ") || "none"})`
  );
  assert.deepEqual(
    pkg.quality.substanceIssues,
    [],
    `substance issues after editor: ${pkg.quality.substanceIssues.join("; ")}`
  );
  // Grounding: communities only from the brief, never invented.
  assert.ok(pkg.targetCommunities.length >= 3);
  const briefNames = new Set(brief.communities.map((c) => c.name));
  for (const c of pkg.targetCommunities) {
    assert.ok(briefNames.has(c.name), `community "${c.name}" is not in the brief`);
  }
  // Substance carries real weight: 40% of the overall score.
  const avgSocial =
    pkg.channels.reduce((a, c) => a + c.report.score, 0) / pkg.channels.length;
  const expectedTotal = Math.round(
    0.4 * pkg.scores.substance +
      0.6 * ((avgSocial + pkg.scores.seo + pkg.scores.aeo + pkg.scores.geo) / 4)
  );
  assert.equal(
    pkg.scores.total,
    expectedTotal,
    `total ${pkg.scores.total} must weight substance (expected ${expectedTotal})`
  );
  assert.ok(
    pkg.scores.total <= 0.4 * pkg.scores.substance + 0.6 * 100,
    "total must be capped by the substance contribution"
  );

  const graph = (pkg.jsonLd["@graph"] as Array<{ "@type": string }>) ?? [];
  assert.ok(graph.some((n) => n["@type"] === "FAQPage"));
  ok(
    "content quality loop (draft → repair → editor)",
    `specs met · substance ${pkg.scores.substance} · SEO ${pkg.scores.seo} · AEO ${pkg.scores.aeo} · GEO ${pkg.scores.geo} · overall ${pkg.scores.total} · ${calls.join(" → ")}`
  );

  // ── Free-text routing (brief → job, chitchat → short reply) ──────────
  const { routeFreeText } = await import("../src/telegram/intent.js");
  const briefish = await routeFreeText("LinkedIn post about QR ordering for cafes");
  assert.equal(briefish.intent, "create", "brief-shaped text must become a job");
  const casual = await routeFreeText(
    "hi, I've done some quality improvement for you. how do you think about your current situation. it's okay, just reply short"
  );
  assert.equal(casual.intent, "chat", "chitchat must NOT become a content job");
  assert.ok(
    casual.intent === "chat" && casual.reply.length > 0,
    "chat path must return a reply"
  );
  assert.ok(calls.includes("intent"), `expected one intent call, got: ${calls.join(",")}`);
  ok(
    "free-text routing",
    `chitchat → chat · brief → create · reply "${(casual as { reply: string }).reply.slice(0, 36)}…"`
  );

  // ── Job state machine ────────────────────────────────────────────────
  runner.syncTenants();
  const events: string[] = [];
  runner.setJobHandlers({
    onCompleted: (id, type) => void events.push(`completed:${type}:${id}`),
    onFailed: (id, err) => void events.push(`failed:${id}:${err}`),
  });

  const rJob = runner.createJob("co-define", "research", "custom POS for cafes");
  await runner.runJob(rJob);
  assert.equal(runner.getJob(rJob)?.status, "completed");
  assert.equal(runner.researchForJob(rJob)?.topic, "custom POS for cafes");

  const cJob = runner.createJob("co-define", "create", "LinkedIn post about POS for cafes");
  await runner.runJob(cJob);
  assert.equal(runner.getJob(cJob)?.status, "awaiting_approval");
  const out = JSON.parse(runner.getJob(cJob)?.outputJson ?? "{}");
  assert.ok(out.shortFormScript, "output must contain the content package");
  // Auto-research grounding: /create with no linked brief researches first.
  assert.equal(
    out.grounding?.source,
    "auto",
    `expected auto-research grounding, got ${JSON.stringify(out.grounding)}`
  );
  assert.equal(out.quality?.grounded, true);
  assert.ok(runner.researchForJob(cJob), "auto-research brief must be persisted for the job");
  assert.deepEqual(out.quality?.specFailures ?? ["missing"], [], "create job must ship spec-clean");
  ok(
    "job state machine + auto-research grounding",
    `queued→awaiting_approval · grounding ${out.grounding?.source} · substance ${out.scores?.substance}`
  );

  // Dossier job: reuses the linked research brief, exports MD + PDF.
  const dJob = runner.createJob("co-define", "dossier", "custom POS for cafes", {
    researchJobId: rJob,
  });
  await runner.runJob(dJob);
  assert.equal(runner.getJob(dJob)?.status, "completed", "dossier job completes");
  const dOut = JSON.parse(runner.getJob(dJob)?.outputJson ?? "{}");
  assert.ok(dOut.summary && dOut.samples, "dossier output persisted");
  const mdPath = resolve("output", "co-define", dJob, "dossier.md");
  const pdfPath = resolve("output", "co-define", dJob, "dossier.pdf");
  assert.ok(existsSync(mdPath), "Markdown export written");
  assert.ok(existsSync(pdfPath), "PDF export written");

  // Failure path: unknown tenant → failed status + handler notified
  const fJob = runner.createJob("co-define", "research", "x");
  // force failure: job points at a tenant registered in DB but with no folder
  const { db } = await import("../src/db/client.js");
  const { jobs, tenants, dossiers } = await import("../src/db/schema.js");
  const { eq } = await import("drizzle-orm");
  db.insert(tenants)
    .values({ slug: "ghost-tenant", name: "Ghost", configPath: "tenants/ghost-tenant", createdAt: new Date() })
    .onConflictDoNothing()
    .run();
  db.update(jobs).set({ tenantSlug: "ghost-tenant" }).where(eq(jobs.id, fJob)).run();
  await runner.runJob(fJob);
  assert.equal(runner.getJob(fJob)?.status, "failed");
  assert.ok(runner.getJob(fJob)?.error?.includes("Unknown tenant"));

  const dRow = db.select().from(dossiers).all().find((r) => r.jobId === dJob);
  assert.ok(dRow && dRow.language === "en", "dossier row persisted with language");
  assert.equal(JSON.parse(dRow.payloadJson).topic, "custom POS for cafes");

  assert.equal(events.length, 4);
  assert.ok(events[0]?.startsWith(`completed:research:${rJob}`), events[0]);
  assert.ok(events[1]?.startsWith(`completed:create:${cJob}`), events[1]);
  assert.ok(events[2]?.startsWith(`completed:dossier:${dJob}`), events[2]);
  assert.ok(events[3]?.startsWith(`failed:${fJob}`), events[3]);
  ok("job state machine", `queued→completed / awaiting_approval / dossier completed / failed, ${events.length} handler events`);

  console.log("\n" + results.join("\n"));
  console.log("\n🧪 PIPELINE TEST PASSED — LLM client, quality loop, scorers and job runner all wired.");
} finally {
  server.close();
  rmSync(pageCacheDir, { recursive: true, force: true });
}
