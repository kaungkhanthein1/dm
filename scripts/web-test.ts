/**
 * Web dashboard test: boots the real HTTP handler against an isolated
 * database seeded with fixtures, then asserts the routes, the auth gate and
 * the path-traversal guard end to end. No bot, no LLM, no network.
 */
import "./web-env.js";
import { createServer } from "node:http";
import { eq } from "drizzle-orm";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { AddressInfo } from "node:net";
import { initDb, db } from "../src/db/client.js";
import { approvals, books, budgetAlerts, dossiers, jobs, llmUsage, publications, researchBriefs, tenants } from "../src/db/schema.js";
import { createHandler } from "../src/web/server.js";
import { SESSION_COOKIE } from "../src/web/auth.js";
import { OUTPUT_ROOT } from "../src/render/renderer.js";
import { env } from "../src/config.js";

initDb();

// ── fixtures ─────────────────────────────────────────────────────────────
const TENANT = "web-test";
const RESEARCH_JOB = "wt-research-01";
const CREATE_JOB = "wt-create-01";
const FAILED_JOB = "wt-fail-01";
const BRIEF_ID = "brief-wt-01";
const DOSSIER_ID = "dos-wt-01";
const EPISODE_ID = "ep-wt-01";
const NOW = Date.now() - 3_600_000;

// A dossier payload with Burmese text and an XSS attempt in the model output.
const dossierPayload = {
  language: "my",
  topic: "မြန်မာစာအုပ်",
  summary: "ဇာတ်လမ်းအကြောင်းအကျဉ်း <script>alert('xss')</script>",
  findings: [
    {
      claim: "စျေးကွက်တွင် ဝယ်လိုအားမြင့်မားသည်",
      evidence: [{ url: "https://example.com/market", excerpt: "အချက်အလက်" }],
      confidence: "high",
      singleSource: false,
    },
  ],
  references: [
    {
      rank: 1,
      url: "https://example.com/market",
      title: "Market note",
      domain: "example.com",
      tier: "tier-2",
      authorityScore: 40,
      why: "first-party data",
    },
  ],
  talkingPoints: ["တစ်ချက်", "နှစ်ချက်"],
  notes: "မပြောရန်",
  samples: { kind: "channel", items: [{ title: "နမူနာ", body: "စာသား" }] },
};

const episodePayload = {
  language: "my",
  mode: "commentary-only",
  book: { title: "မြစ်လှေသား", author: "က.မောင်" },
  episodes: [
    { n: 1, title: "စတင်မိတ်ဆက်ခြင်း", summary: "အကျဉ်းချုပ်", minutes: 10, verbatim: false },
    { n: 2, title: "စာပိုဒ်ဖတ်ခြင်း", summary: "word for word", minutes: 15, verbatim: true },
  ],
  scriptOpening: "မင်္ဂလာပါခင်ဗျာ။",
  needsNarratorReview: true,
  titles: { my: "မြစ်လှေသား", en: "The River Boat" },
  description: { my: "ဖော်ပြချက်", en: "A description" },
  keywords: { my: ["မြန်မာစာအုပ်"], en: ["burmese audiobook"] },
  notes: "draft",
};

const brief = {
  topic: "Co-define: product design sprint pricing",
  objective: "Find where founders stall when buying a design sprint.",
  painPoints: ["Unclear deliverables", "No fixed price"],
  trendingAngles: ["Sprint in a week", "Fixed-scope pricing"],
  outreachAngles: ["Offer a teardown"],
  contentIdeas: ["What a sprint actually ships"],
  keywordClusters: [{ cluster: "design sprint", keywords: ["design sprint cost", "sprint agency"] }],
  communities: [
    { name: "r/startups", platform: "reddit", why: "Founders scoping work", url: "https://reddit.com/r/startups" },
  ],
  sources: [{ title: "Example source", url: "https://example.com/pricing" }],
  findings: [
    {
      claim: "Buyers want a fixed price.",
      evidence: [{ url: "https://example.com/pricing", excerpt: "a fixed price for five days" }],
      confidence: "medium",
      singleSource: true,
    },
  ],
};

const pkg = {
  serviceSlug: "design-sprint",
  channels: [
    { channel: "instagram", caption: "A sprint that ships in five days. <script>alert(1)</script>", charLimit: 2200 },
    { channel: "linkedin", caption: "Founders stall on scope, not price.", charLimit: 3000 },
  ],
  shortFormScript: "Hook: five days, one shipped flow.",
  webSnippet: {
    title: "Design sprint pricing",
    metaDescription: "Fixed-scope design sprints.",
    headings: ["What you get", "What it costs"],
    body: "A body long enough to render. ".repeat(20),
  },
  seoReport: {},
  aeoReport: { answerBlock: { question: "What does a design sprint cost?", answer: "A fixed price for five days." } },
  geoReport: {},
  substanceReport: {},
  jsonLd: { "@type": "Service" },
  targetCommunities: brief.communities,
  quality: { grounded: true, sources: 12, repaired: false },
  grounding: { source: "linked", topic: brief.topic },
  scores: { seo: 94, aeo: 100, geo: 88, substance: 96, total: 95 },
};

const seed = async (): Promise<void> => {
  // Phase C: the factory strip reads tenants/<slug>/topics.yaml, so the
  // test workspace needs a real folder. Created here, removed in finally —
  // never committed, never visible to the running bot.
  mkdirSync(join("tenants", TENANT), { recursive: true });
  writeFileSync(
    join("tenants", TENANT, "brand.yaml"),
    [
      `slug: ${TENANT}`,
      "name: Web Test",
      "kind: company",
      "tagline: Web test workspace",
      "description: Fixture workspace created by scripts/web-test.ts.",
      "voice:",
      "  tone:",
      "    - plain",
      "visual:",
      "  colors:",
      '    bg: "#0E1512"',
      '    surface: "#16201B"',
      '    primary: "#4ADE80"',
      '    text: "#FFFFFF"',
      '    muted: "#A3B3AC"',
      "",
    ].join("\n")
  );
  writeFileSync(join("tenants", TENANT, "seo-aeo.yaml"), "primaryKeywords: []\n");
  writeFileSync(
    join("tenants", TENANT, "topics.yaml"),
    [
      "topics:",
      // Matches RESEARCH_JOB's prompt exactly → lastStatus completed.
      "  - topic: Research design sprint pricing",
      "    cadence: weekly",
      "    kind: research",
      // Matches FAILED_TOPIC_JOB below → the strip must show the failure.
      "  - topic: Stale topic that failed",
      "    cadence: monthly",
      "    kind: dossier",
      "",
    ].join("\n")
  );

  await db
    .insert(tenants)
    .values([
      { slug: TENANT, name: "Web Test", configPath: "tenants/web-test.yaml", createdAt: new Date(NOW) },
      { slug: "audiobooks", name: "Audiobooks", configPath: "tenants/audiobooks/brand.yaml", createdAt: new Date(NOW) },
      { slug: "co-define", name: "Co-define", configPath: "tenants/co-define/brand.yaml", createdAt: new Date(NOW) },
    ])
    .onConflictDoNothing();

  await db
    .insert(jobs)
    .values([
      {
        id: RESEARCH_JOB,
        tenantSlug: TENANT,
        type: "research",
        prompt: "Research design sprint pricing",
        status: "completed",
        outputJson: JSON.stringify(brief),
        createdAt: new Date(NOW),
        updatedAt: new Date(NOW + 1000),
      },
      {
        id: CREATE_JOB,
        tenantSlug: TENANT,
        type: "create",
        prompt: "Create a launch post for design sprints",
        status: "awaiting_approval",
        outputJson: JSON.stringify(pkg),
        createdAt: new Date(NOW + 2000),
        updatedAt: new Date(NOW + 3000),
      },
      {
        id: FAILED_JOB,
        tenantSlug: TENANT,
        type: "create",
        prompt: 'Failed job with <script>alert("xss")</script> in it',
        status: "failed",
        error: "LLM 429 after 6 attempts",
        createdAt: new Date(NOW + 4000),
        updatedAt: new Date(NOW + 5000),
      },
      {
        // Phase C: a standing topic whose newest run failed — the Today
        // strip has to report that honestly instead of "completed".
        id: "wt-topic-fail-01",
        tenantSlug: TENANT,
        type: "dossier",
        prompt: "Stale topic that failed",
        status: "failed",
        error: "Burmese-language guard failed",
        createdAt: new Date(NOW + 6000),
        updatedAt: new Date(NOW + 6500),
      },
    ])
    .onConflictDoNothing();

  // Phase C: a priced month-to-date spend ($400 at $100/$200 per 1M) with a
  // $1000 cap → the cost line and the 40% budget line both render.
  await db.delete(llmUsage);
  await db.delete(budgetAlerts);
  await db
    .insert(llmUsage)
    .values([
      {
        id: "wt-use-01",
        jobId: RESEARCH_JOB,
        model: "web-test-model",
        promptTokens: 2_000_000,
        completionTokens: 1_000_000,
        // Now, not NOW: month-to-date only counts the current UTC month, and
        // NOW sits an hour back — on the 1st that would fall outside it.
        createdAt: new Date(),
      },
    ])
    .run();

  // Phase D: Book Shelf rows — two in channel (`audiobooks`), one in company.
  await db.delete(books);
  await db
    .insert(books)
    .values([
      {
        id: "bk-wt-pd",
        tenantSlug: "audiobooks",
        title: "Old Burmese Classic",
        author: "Sayagyi <script>alert(1)</script>",
        rightsJson: JSON.stringify({
          status: "public_domain",
          jurisdiction: "Myanmar",
          authorDeathYear: 1925,
          textProvenance: { kind: "original", detail: "1920 print" },
          translationStatus: "unknown",
          sourceUrl: "https://example.org/classic",
          verifiedAt: new Date().toISOString(),
        }),
        stage: "shortlisted",
        sourceUrl: "https://example.org/classic",
        scoutRank: 1,
        jobId: null,
        createdAt: new Date(NOW),
        updatedAt: new Date(NOW),
      },
      {
        id: "bk-wt-unk",
        tenantSlug: "audiobooks",
        title: "မြန်မာဝတ္ထု",
        author: "Modern Author",
        rightsJson: JSON.stringify({
          status: "unknown",
          jurisdiction: "",
          authorDeathYear: null,
          textProvenance: "unknown",
          sourceUrl: "",
          verifiedAt: "",
        }),
        stage: "episode_plan",
        sourceUrl: "https://example.org/modern",
        scoutRank: 2,
        jobId: null,
        createdAt: new Date(NOW),
        updatedAt: new Date(NOW),
      },
      {
        id: "bk-wt-co",
        tenantSlug: "co-define",
        title: "Company-Only Book",
        author: "Nope",
        rightsJson: JSON.stringify({ status: "unknown" }),
        stage: "scouted",
        sourceUrl: "https://example.org/co",
        scoutRank: 1,
        jobId: null,
        createdAt: new Date(NOW),
        updatedAt: new Date(NOW),
      },
    ])
    .run();

  // Phase E: channel Library items for testing copyable next-step commands.
  await db
    .insert(jobs)
    .values([
      {
        id: "wt-ch-dos-01",
        tenantSlug: "audiobooks",
        type: "dossier",
        prompt: "Burmese classic dossier",
        status: "completed",
        createdAt: new Date(NOW),
        updatedAt: new Date(NOW),
      },
      {
        id: "wt-ch-scout-01",
        tenantSlug: "audiobooks",
        type: "scout",
        prompt: "Classic Burmese scout",
        status: "completed",
        createdAt: new Date(NOW),
        updatedAt: new Date(NOW),
      },
    ])
    .onConflictDoNothing();
  await db
    .insert(dossiers)
    .values([
      {
        id: "ch-dos-wt-01",
        jobId: "wt-ch-dos-01",
        kind: "dossier",
        topic: "မြန်မာဂန္ထဝင်",
        language: "my",
        payloadJson: JSON.stringify(dossierPayload),
        reviewedAt: null,
        createdAt: new Date(NOW + 1000),
      },
      {
        id: "ch-scout-wt-01",
        jobId: "wt-ch-scout-01",
        kind: "scout",
        topic: "Classic Burmese scout",
        language: "my",
        payloadJson: JSON.stringify({ topic: "Classic Burmese scout", language: "my", books: [], generatedAt: new Date(NOW).toISOString() }),
        createdAt: new Date(NOW + 2000),
      },
    ])
    .onConflictDoNothing();

  await db
    .insert(researchBriefs)
    .values({
      id: BRIEF_ID,
      jobId: RESEARCH_JOB,
      topic: brief.topic,
      briefJson: JSON.stringify(brief),
      createdAt: new Date(NOW + 1000),
    })
    .onConflictDoNothing();

  await db
    .insert(dossiers)
    .values([
      {
        id: DOSSIER_ID,
        jobId: RESEARCH_JOB,
        kind: "dossier",
        topic: "မြန်မာစာအုပ်",
        language: "my",
        payloadJson: JSON.stringify(dossierPayload),
        createdAt: new Date(NOW + 6000),
      },
      {
        id: EPISODE_ID,
        jobId: CREATE_JOB,
        kind: "episode",
        topic: "မြစ်လှေသား",
        language: "my",
        payloadJson: JSON.stringify(episodePayload),
        createdAt: new Date(NOW + 7000),
      },
    ])
    .onConflictDoNothing();

  // The web-test DB persists between runs — every run starts unreviewed,
  // otherwise the Phase A3 banner check would see the previous run's flag.
  await db.update(dossiers).set({ reviewedAt: null }).where(eq(dossiers.id, DOSSIER_ID)).run();
  // Same reason: an earlier run may have stored an older version of the brief.
  await db.update(researchBriefs).set({ briefJson: JSON.stringify(brief) }).where(eq(researchBriefs.id, BRIEF_ID)).run();
  await db.update(jobs).set({ outputJson: JSON.stringify(brief) }).where(eq(jobs.id, RESEARCH_JOB)).run();
  await db.update(jobs).set({ inputJson: JSON.stringify({ researchJobId: RESEARCH_JOB }) }).where(eq(jobs.id, CREATE_JOB)).run();

  await db
    .insert(approvals)
    .values({
      id: "appr-wt-01",
      jobId: CREATE_JOB,
      decision: "approve",
      decidedByChatId: "2098454973",
      decidedAt: new Date(NOW + 4000),
    })
    .onConflictDoNothing();

  await db
    .insert(publications)
    .values({
      id: "pub-wt-01",
      jobId: CREATE_JOB,
      channel: "instagram",
      adapter: "dryrun",
      status: "dry_run",
      publishedAt: new Date(NOW + 5000),
    })
    .onConflictDoNothing();
};

// ── assertions ───────────────────────────────────────────────────────────
let passed = 0;
let failed = 0;

function check(name: string, ok: boolean, detail = ""): void {
  if (ok) {
    passed++;
    console.log(`✅ ${name}`);
  } else {
    failed++;
    console.log(`❌ ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

async function run(): Promise<void> {
  await seed();

  // A real PNG so the asset route has something to serve.
  const assetRel = join(TENANT, "wt-create-01", "hero.png");
  const assetAbs = resolve(process.env.OUTPUT_DIR ?? "output", assetRel);
  mkdirSync(dirname(assetAbs), { recursive: true });
  writeFileSync(
    assetAbs,
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64"
    )
  );

  const handler = createHandler(() => ({ bot: "test", uptimeSec: 1 }));
  const server = createServer((req, res) => {
    void handler(req, res);
  });
  await new Promise<void>((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const get = (path: string, cookie?: string) =>
    fetch(base + path, { redirect: "manual", headers: cookie ? { cookie } : {} });
  const postLogin = (password: string) =>
    fetch(base + "/login", {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ password }).toString(),
    });

  try {
    // 1. Health — the contract Elastic Beanstalk relies on.
    const health = await fetch(`${base}/health`);
    const healthJson = (await health.json()) as Record<string, unknown>;
    check("/health returns 200 + ok:true", health.status === 200 && healthJson.ok === true);

    // 2. Unauthenticated / shows the login form, never data.
    const anon = await get("/");
    const anonBody = await anon.text();
    check(
      "anonymous / → login form, no data leak",
      anon.status === 200 && anonBody.includes("Password") && !anonBody.includes("Recent jobs"),
      `status ${anon.status}`
    );
    check(
      "HTML is noindex",
      (anon.headers.get("x-robots-tag") ?? "").includes("noindex")
    );

    // 3. Wrong password.
    const bad = await postLogin("definitely-wrong");
    check("wrong password → 401", bad.status === 401, `status ${bad.status}`);

    // 4. Correct password issues a session cookie.
    const good = await postLogin("web-test-password-123");
    const setCookie = good.headers.get("set-cookie") ?? "";
    check(
      "correct password → 302 + HttpOnly cookie",
      good.status === 302 && setCookie.includes(`${SESSION_COOKIE}=`) && setCookie.includes("HttpOnly"),
      `status ${good.status} cookie=${setCookie.slice(0, 40)}`
    );
    const cookie = `${setCookie.split(";")[0] as string}; dm_ws=${TENANT}`;

    // 5. Authenticated overview.
    const home = await get("/", cookie);
    const homeBody = await home.text();
    check(
      "authenticated / → Today leads with the waiting draft",
      home.status === 200 && homeBody.includes("Your next decision, 1 of 1 draft waiting")
    );
    check(
      "Today counts failures but leaves the errors to Activity",
      homeBody.includes("2 failed jobs are in") && !homeBody.includes("LLM 429")
    );
    check(
      "Today shows quotes behind the research, and the post itself as unverified",
      homeBody.includes("has 1 claim with a quote, from 1 site") && homeBody.includes("Everything else the post says.")
    );

    // 5b. Phase 1 product pass: Today keeps Latest; Activity (/jobs) holds
    // Factory schedule, cost + budget lines, and system health.
    check(
      "Today lists the open dossier with its canonical /dossiers link",
      homeBody.includes("After that") &&
        homeBody.includes(`/dossiers/${DOSSIER_ID}`) &&
        !homeBody.includes(`/library/${DOSSIER_ID}`),
      "After that"
    );
    check(
      "Today omits operator-only Factory/cost/sysline clutter",
      !homeBody.includes("Factory schedule") && !homeBody.includes("month to date")
    );
    const activityBody = await (await get("/jobs", cookie)).text();
    check(
      "factory strip lists the standing topic with its cadence on Activity",
      activityBody.includes("Research design sprint pricing") && activityBody.includes("research · weekly"),
      "topic row"
    );
    check(
      "factory strip reports the failed run honestly on Activity",
      activityBody.includes("Stale topic that failed") &&
        /class="st-fail"[^>]*>failed/.test(activityBody),
      "failed status chip"
    );
    check(
      "factory strip shows the next run window on Activity",
      activityBody.includes("next") && /class="tp-next">next <time[^>]*>in \d+ (minute|hour|day|month)s?/.test(activityBody),
      "next-run column uses a future tense, not 'just now'"
    );
    check(
      "cost line reports priced month-to-date spend on Activity",
      activityBody.includes("$400.00") && activityBody.includes("month to date"),
      "cost line"
    );
    check(
      "budget line shows the cap and the share used on Activity",
      activityBody.includes("Budget $1000.00/month") && activityBody.includes("40% used"),
      "budget line"
    );
    const libRedir = await get(`/library/${DOSSIER_ID}`, cookie);
    check(
      "/library/:id redirects 302 to canonical /dossiers/:id",
      libRedir.status === 302 && libRedir.headers.get("location") === `/dossiers/${DOSSIER_ID}`,
      `status ${libRedir.status} loc ${libRedir.headers.get("location")}`
    );
    check(
      "needs-you includes the unreviewed Burmese dossier with its command",
      homeBody.includes(`/reviewed ${DOSSIER_ID}`) && homeBody.includes("Waiting for your review"),
      "review item"
    );

    // 6. Jobs list + filter.
    const jobList = await get("/jobs", cookie);
    check("/jobs lists prompts", jobList.status === 200 && (await jobList.text()).includes("design sprints"));
    const failedList = await get("/jobs?status=failed", cookie);
    const failedBody = await failedList.text();
    check(
      "status filter works and escapes HTML",
      failedList.status === 200 && failedBody.includes("&lt;script&gt;") && !failedBody.includes("<script>alert"),
      `status ${failedList.status}`
    );

    // 7. Job detail: scores, captions, approvals, publications.
    const createDetail = await get(`/jobs/${CREATE_JOB}`, cookie);
    const createBody = await createDetail.text();
    check("create job shows scores", createBody.includes(">95<"));
    check("create job shows channel captions", createBody.includes("Founders stall on scope"));
    check("create job shows approval history", createBody.includes("2098454973"));
    check("create job shows publication row", createBody.includes("dryrun"));
    check("caption HTML is escaped", createBody.includes("&lt;script&gt;") && !createBody.includes("<script>alert"));

    const researchDetail = await get(`/jobs/${RESEARCH_JOB}`, cookie);
    check(
      "research job links its brief",
      researchDetail.status === 200 && (await researchDetail.text()).includes(`/research/${RESEARCH_JOB}`)
    );

    const missingJob = await get("/jobs/does-not-exist", cookie);
    check("unknown job → 404", missingJob.status === 404, `status ${missingJob.status}`);

    // 8. Research views.
    const researchList = await get("/research", cookie);
    check("/research lists briefs", researchList.status === 200 && (await researchList.text()).includes("design sprint pricing"));    const byBrief = await get(`/research/${BRIEF_ID}`, cookie);
    const briefBody = await byBrief.text();
    check("brief detail shows pain points", briefBody.includes("Unclear deliverables"));
    check("brief detail links sources", briefBody.includes("https://example.com/pricing"));
    const byJob = await get(`/research/${RESEARCH_JOB}`, cookie);
    check("brief reachable by job id", byJob.status === 200 && (await byJob.text()).includes("Unclear deliverables"));

    const intel = await get("/intel", cookie);
    const intelBody = await intel.text();
    // The test process sees the real tenants/ folder, so co-define's
    // monitoring view renders even though this database has no intel rows.
    check(
      "/intel renders for a monitored tenant",
      intel.status === 200 &&
        (intelBody.includes("Rank tracking") || intelBody.includes("Tier A intelligence")),
      `status ${intel.status}`
    );
    const anonIntel = await get("/intel");
    check(
      "/intel without a session → redirected to login",
      anonIntel.status === 302 && (anonIntel.headers.get("location") ?? "") === "/",
      `status ${anonIntel.status}`
    );

    // 8b. Library (Phase 5): list, present view, escaping, PDF, switcher.
    const library = await get("/library", cookie);
    const libraryBody = await library.text();
    check(
      "/library lists dossiers and episode plans",
      library.status === 200 &&
        libraryBody.includes("/dossiers/") &&
        libraryBody.includes("Dossier") &&
        libraryBody.includes("Episode plan") &&
        libraryBody.includes('id="lib-q"') &&
        libraryBody.includes("Waiting for your review") &&
        libraryBody.includes("Needs your review") &&
        !/>\s*Ready\s*</.test(libraryBody),
      `status ${library.status}`
    );
    check("library nav is in the header", libraryBody.includes('href="/library"'));

    const present = await get(`/dossiers/${DOSSIER_ID}`, cookie);
    const presentBody = await present.text();
    check(
      "present view shows Burmese content with the Myanmar face",
      present.status === 200 &&
        presentBody.includes("မြန်မာစာအုပ်") &&
        presentBody.includes("Noto Sans Myanmar"),
      `status ${present.status}`
    );
    check(
      "present view escapes model output",
      presentBody.includes("&lt;script&gt;") && !presentBody.includes("<script>alert('xss')</script>")
    );
    check("present view lists references", presentBody.includes("example.com") && presentBody.includes("tier-2"));
    check(
      "dossier detail shows reliability panel and warning for 1-domain fixture",
      presentBody.includes("Reliability.") &&
        presentBody.includes("1 independent domain") &&
        presentBody.includes("<strong>Not cross-checked.</strong>")
    );
    check("present view links the source job", presentBody.includes(`/jobs/${RESEARCH_JOB}`));

    // Phase A3: Burmese dossier = draft until /reviewed clears the flag.
    check(
      "Burmese dossier shows 'Draft: needs narrator review'",
      presentBody.includes("Draft: needs narrator review") &&
        presentBody.includes(`/reviewed ${DOSSIER_ID}`),
      "draft banner"
    );
    db.update(dossiers)
      .set({ reviewedAt: new Date() })
      .where(eq(dossiers.id, DOSSIER_ID))
      .run();
    const afterReview = await get(`/dossiers/${DOSSIER_ID}`, cookie);
    const afterBody = await afterReview.text();
    check(
      "after /reviewed the draft banner is gone",
      afterBody.includes("no longer a draft") && !afterBody.includes("needs narrator review"),
      `status ${afterReview.status}`
    );

    const epPresent = await get(`/dossiers/${EPISODE_ID}`, cookie);
    const epBody = await epPresent.text();
    check(
      "episode present view shows the rights mode + script draft",
      epBody.includes("Commentary only") && epBody.includes("မင်္ဂလာပါခင်ဗျာ။") && epBody.includes("verbatim")
    );
    check(
      "episode plan never carries the dossier draft banner",
      !epBody.includes("Draft: needs narrator review")
    );

    const missingDossier = await get("/dossiers/nope", cookie);
    check("unknown dossier → 404", missingDossier.status === 404, `status ${missingDossier.status}`);

    // The PDF only exists after a real job ran; 404 is the honest answer.
    const noPdf = await get(`/dossiers/${DOSSIER_ID}/pdf`, cookie);
    check("dossier PDF without a file → 404", noPdf.status === 404, `status ${noPdf.status}`);

    // The page never offers a file that is not there, and says what is missing.
    const detail = async (id: string): Promise<string> => (await get(`/dossiers/${id}`, cookie)).text();
    const pdfLinkHref = `href="/dossiers/${DOSSIER_ID}/pdf"`;
    const [withoutPdf, withoutCover] = [await detail(DOSSIER_ID), await detail(EPISODE_ID)];
    check(
      "missing PDF or cover is stated, with no dead download link",
      withoutPdf.includes("<strong>No PDF.</strong>") &&
        !withoutPdf.includes(pdfLinkHref) &&
        withoutCover.includes("<strong>No cover.</strong>")
    );
    const pdfDir = resolve(process.env.OUTPUT_DIR ?? "output", TENANT, RESEARCH_JOB);
    mkdirSync(pdfDir, { recursive: true });
    writeFileSync(join(pdfDir, "dossier.pdf"), "%PDF-1.4 test");
    const withPdf = await detail(DOSSIER_ID);
    const pdfOk = await get(`/dossiers/${DOSSIER_ID}/pdf`, cookie);
    rmSync(pdfDir, { recursive: true, force: true });
    check(
      "existing PDF is offered and downloads",
      withPdf.includes(pdfLinkHref) && !withPdf.includes("No PDF.") && pdfOk.status === 200,
      `status ${pdfOk.status}`
    );

    // Workspace switcher: valid slug sets the cookie, unknown slug 404s.
    const switchOk = await get("/workspace/co-define", cookie);
    const switchCookie = switchOk.headers.get("set-cookie") ?? "";
    check(
      "/workspace/:slug → 302 + workspace cookie",
      switchOk.status === 302 && switchCookie.includes("dm_ws=co-define"),
      `status ${switchOk.status} cookie=${switchCookie.slice(0, 40)}`
    );
    const switchBad = await get("/workspace/no-such-tenant", cookie);
    check("unknown workspace → 404", switchBad.status === 404, `status ${switchBad.status}`);
    const wsHome = await get("/", `${cookie}; ${switchCookie.split(";")[0]}`);
    check(
      "switched session shows the other workspace's brand",
      (await wsHome.text()).includes("Co-define"),
      "brand label"
    );
    const anonSwitch = await get("/workspace/co-define");
    check(
      "switcher needs a session",
      anonSwitch.status === 302 && (anonSwitch.headers.get("location") ?? "") === "/"
    );

    // 8c. Phase A: every read is scoped to the active workspace.
    const other = cookie.replace(`dm_ws=${TENANT}`, "dm_ws=co-define");
    const channelWs = cookie.replace(`dm_ws=${TENANT}`, "dm_ws=audiobooks");

    const jobsOther = await get("/jobs", other);
    const jobsOtherBody = await jobsOther.text();
    check(
      "/jobs never shows another workspace's jobs",
      jobsOther.status === 200 &&
        !jobsOtherBody.includes("design sprint pricing") &&
        !jobsOtherBody.includes("Failed job with"),
      `status ${jobsOther.status}`
    );
    const homeOther = await get("/", other);
    check(
      "Today is scoped: no draft from the other workspace",
      (await homeOther.text()).includes("Nothing is waiting for your decision.")
    );
    const libOther = await get("/library", other);
    check("/library scoped to the workspace", !(await libOther.text()).includes("မြန်မာစာအုပ်"));
    const libChannel = await (await get("/library", channelWs)).text();
    check(
      "channel /library shows the copyable review command",
      libChannel.includes("/reviewed ch-dos-wt-01") &&
        libChannel.includes('data-copy="/reviewed ch-dos-wt-01"') &&
        libChannel.includes('src="/static/app.js"')
    );
    const resOther = await get("/research", other);
    check("/research scoped to the workspace", !(await resOther.text()).includes("design sprint pricing"));

    const jobOther = await get(`/jobs/${CREATE_JOB}`, other);
    check(
      "job detail across workspaces → 'belongs to' page, not the data",
      jobOther.status === 403 && (await jobOther.text()).includes("Belongs to the web-test workspace"),
      `status ${jobOther.status}`
    );
    const briefOther = await get(`/research/${BRIEF_ID}`, other);
    check("brief across workspaces → 403", briefOther.status === 403, `status ${briefOther.status}`);
    const dosOther = await get(`/dossiers/${DOSSIER_ID}`, other);
    check(
      "dossier across workspaces → 403",
      dosOther.status === 403 && (await dosOther.text()).includes("Belongs to the web-test workspace"),
      `status ${dosOther.status}`
    );
    const pdfOther = await get(`/dossiers/${DOSSIER_ID}/pdf`, other);
    check("dossier PDF across workspaces → 403", pdfOther.status === 403, `status ${pdfOther.status}`);

    const intelCo = await get("/intel", other);
    check("intel shows the switched workspace's own config", (await intelCo.text()).includes("co-define.vercel.app"));
    const intelChannel = await get("/intel", channelWs);
    const intelChannelBody = await intelChannel.text();
    check(
      "intel never leaks another workspace's site",
      !intelChannelBody.includes("co-define.vercel.app") && intelChannelBody.includes("Tier A intelligence")
    );

    // 8b. Books: auth, workspace gate, scoping, escaping, and no invented clearance.
    const anonBooks = await get("/books");
    check("/books without a session → login", anonBooks.status === 302, `status ${anonBooks.status}`);
    const oldShelf = await get("/shelf", channelWs);
    const oldGuide = await get("/guide", channelWs);
    check(
      "old addresses redirect",
      oldShelf.headers.get("location") === "/books" && oldGuide.headers.get("location") === "/help"
    );
    const coBooks = await get("/books", other);
    const coNav = await (await get("/", other)).text();
    check("Books is channel-only: 404 and no nav link elsewhere", coBooks.status === 404 && !coNav.includes('href="/books"'));

    const booksRes = await get("/books", channelWs);
    const booksBody = await booksRes.text();
    check(
      "/books escapes HTML, renders Burmese, and scopes by workspace",
      booksRes.status === 200 &&
        booksBody.includes("Old Burmese Classic") &&
        !booksBody.includes("<script>alert(1)</script>") &&
        booksBody.includes("မြန်မာဝတ္ထု") &&
        !booksBody.includes("Company-Only Book")
    );
    const pdHref = booksBody.match(/href="(\/books\/[a-f0-9]+)"><div><h3>Old Burmese Classic/)?.[1] ?? "";
    const pdBook = await (await get(pdHref, channelWs)).text();
    // This fixture is the strongest rights note dm can write: public domain,
    // Myanmar, dated today. It still must not read as cleared.
    check(
      "a public-domain note never reads as cleared",
      pdBook.includes("Do not record yet.") &&
        pdBook.includes("0 of 6 rights checks are done") &&
        pdBook.includes("That is not a check by you.") &&
        !/eligible|cleared for|>\s*Ready\s*</i.test(pdBook)
    );
    // The six rights checks only: the book text has its own section below them.
    const rightsPart = pdBook.slice(pdBook.indexOf("<main"), pdBook.indexOf("<h2>If it clears</h2>"));
    const main = pdBook.slice(pdBook.indexOf("<main"), pdBook.indexOf("</main>"));
    check(
      "book page lists six proofs: noted ones unverified, the rest missing",
      (rightsPart.match(/<li><span class="proof proof-unverified"/g) ?? []).length === 4 &&
        (rightsPart.match(/<li><span class="proof proof-missing"/g) ?? []).length === 2 &&
        !main.includes("proof-you")
    );
    // The operator's own checks replace dm's notes, escaped, and only theirs say verified.
    const { recordCheck, currentChecks } = await import("../src/checks/checks.js");
    const { operatorChecks } = await import("../src/db/schema.js");
    const pdKey = pdHref.split("/").pop()!;
    const book = { kind: "book" as const, id: pdKey };
    const by = { checkedBy: "1" };
    const main2 = async (): Promise<string> => {
      const b = await (await get(pdHref, channelWs)).text();
      return b.slice(b.indexOf("<main"), b.indexOf("</main>"));
    };
    check("book page says how to record a check", main.includes(`data-copy="/check ${pdKey}"`));
    recordCheck("web-test", book, { item: "edition", result: "ok", note: "other workspace", ...by });
    check("another workspace's check does not count", !(await main2()).includes("proof-you"));
    recordCheck("audiobooks", book, { item: "edition", result: "ok", note: "1951 <b>copy</b>", sourceUrl: "https://example.org/scan", ...by });
    const one = await main2();
    check(
      "one check shows its note, link and count, escaped",
      one.includes("Verified by you") && one.includes("1951 &lt;b&gt;copy&lt;/b&gt;") && one.includes("https://example.org/scan") &&
        one.includes("1 of 6 rights checks are done") && one.includes("Do not record yet.")
    );
    recordCheck("audiobooks", book, { item: "translator", result: "problem", note: "in copyright", ...by });
    const flagged = await main2();
    check("a problem says do not record", flagged.includes("You found a problem.") && flagged.includes("Problem found by you") && flagged.includes("No link given."));
    for (const item of ["author_death", "translator", "myanmar", "listeners", "burmese_edition"]) {
      recordCheck("audiobooks", book, { item, result: "ok", note: "looked it up", ...by });
    }
    const all = await main2();
    check(
      "six checks are the operator's judgement, not legal clearance",
      all.includes("You have checked all six.") && all.includes("not legal clearance") && currentChecks("audiobooks", "book", pdKey).size === 6
    );
    await db.delete(operatorChecks).where(eq(operatorChecks.subjectId, pdKey));
    check("book page offers the next safe command", main.includes('data-copy="/stage bk-wt-pd episode_plan"'));
    check("unknown book → 404", (await get("/books/abcdef012345", channelWs)).status === 404);

    // Repeat scouts of one book collapse; the newest record wins; disagreement is stated.
    const scouted = (title: string, rank: number, status: string, allowed: boolean) => ({
      rank, title, author: "Test Author", summary: "s", whyFit: "w", compositeScore: 7,
      rights: { status, textProvenance: { kind: "translation", detail: "such as someone's" } },
      reading: { mode: "x", allowed, reason: "public-domain translation text (verified)", status },
      source: { title: "t", url: "https://example.org/t" },
    });
    const scoutRow = (id: string, books: unknown[], offset: number) => ({
      id, jobId: "wt-ch-scout-01", kind: "scout" as const, topic: "Repeat scout", language: "my" as const,
      payloadJson: JSON.stringify({ books }), createdAt: new Date(NOW + offset),
    });
    // The database persists: clear what a crashed run may have left behind.
    for (const id of ["wt-rep-1", "wt-rep-2", "wt-pl-old", "wt-pl-new", "wt-pl-plan"]) await db.delete(dossiers).where(eq(dossiers.id, id));
    await db.insert(dossiers).values([
      scoutRow("wt-rep-1", [scouted("Repeat Me", 1, "public_domain", true)], 5000),
      scoutRow("wt-rep-2", [scouted("repeat  me", 1, "unknown", false)], 6000),
    ]);
    const [repBooks, repLib, repScout, repToday] = await Promise.all(
      ["/books", "/library", "/dossiers/wt-rep-1", "/"].map(async (p) => (await get(p, channelWs)).text())
    );
    for (const id of ["wt-rep-1", "wt-rep-2"]) await db.delete(dossiers).where(eq(dossiers.id, id));
    check(
      "repeat scouts show one book, and say they disagreed",
      (repBooks!.match(/<h3>repeat {2}me<\/h3>/gi) ?? []).length === 1 &&
        repBooks!.includes("Found by 2 scouts") &&
        repBooks!.includes("Scouts disagreed on its rights: unknown, public domain.")
    );
    check("repeats collapse in the Library", repLib!.includes("Latest of 2 versions"));
    check(
      "channel Today leads with the furthest book, scouted ones after it",
      repToday!.includes("Can you narrate မြန်မာဝတ္ထု? Not proven yet.") && repToday!.includes("<h3>repeat  me</h3>")
    );

    // 8b-2. Planner: queue order, five stages, exact commands, and nothing claimed that dm cannot know.
    const planner = async (c: string, q = ""): Promise<string> => {
      const b = await (await get(`/planner${q}`, c)).text();
      return b.slice(b.indexOf("<main"), b.indexOf("</main>"));
    };
    check("/planner without a session → login", (await get("/planner")).status === 302);
    const { bookKey } = await import("../src/checks/checks.js");
    const plKey = bookKey("Plan Me", "Test Author");
    const evil = "<img src=x onerror=alert(1)>";
    await db.insert(jobs).values({
      id: "wt-pl-ep-01", tenantSlug: "audiobooks", type: "episode", prompt: "episode plan", status: "completed",
      createdAt: new Date(NOW), updatedAt: new Date(NOW),
    }).onConflictDoNothing();
    await db.insert(dossiers).values([
      scoutRow("wt-pl-old", [scouted("Older Find", 1, "public_domain", true)], 7000),
      scoutRow("wt-pl-new", [scouted("Plan Me", 1, "unknown", false), scouted("Fresh Find", 2, "unknown", false)], 8000),
      {
        id: "wt-pl-plan", jobId: "wt-pl-ep-01", kind: "episode", topic: "Plan Me", language: "my", createdAt: new Date(NOW + 9000),
        payloadJson: JSON.stringify({
          ...episodePayload, mode: "full-reading", book: { title: "Plan Me", author: "Test Author" }, scriptOpening: `မင်္ဂလာပါ ${evil}`, notes: evil,
        }),
      },
    ]);
    const coverDir = join(OUTPUT_ROOT, "audiobooks", "wt-pl-ep-01");
    mkdirSync(coverDir, { recursive: true });
    writeFileSync(join(coverDir, "cover.png"), "png");
    const order = (b: string, names: string[]): boolean => {
      const at = names.map((n) => b.indexOf(`>${n}</a></h3>`));
      return at.every((x, i) => x > 0 && (i === 0 || x > at[i - 1]!));
    };
    const pl = await planner(channelWs);
    check(
      "Planner queue: furthest stage first, then the newest scout's order",
      order(pl, ["မြန်မာဝတ္ထု", "Old Burmese Classic", "Plan Me", "Fresh Find", "Older Find"])
    );
    check(
      "Planner marks one active item and says why it is blocked",
      (pl.match(/>Active(, blocked)?</g) ?? []).length === 1 && pl.includes(">Active, blocked<") &&
        pl.includes("6 rights checks not passed by you. dm’s own rule says commentary only: rights unverified or verification stale.")
    );
    const rowsOf = pl.split('<div class="row">').slice(1, 6);
    check(
      "Planner rows say commentary only for every book but the one dm's rule allows",
      rowsOf.length === 5 && rowsOf.every((r) => r.includes("Commentary only, by dm’s own rule.") !== r.includes(">Old Burmese Classic<"))
    );
    const plNav = await (await get("/planner", channelWs)).text();
    check(
      "Planner is in both workspaces' nav, active on its own page",
      plNav.includes('<a href="/planner" class="on">Planner</a>') && coNav.includes('<a href="/planner">Planner</a>')
    );
    const picked = await planner(channelWs, `?book=${plKey}`);
    check(
      "Planner shows the five stages in order",
      ["1. Rights and edition", "2. Source and translation", "3. Episodes and narration", "4. Cover", "5. Publish and export"]
        .map((n) => picked.indexOf(`<span>${n}</span>`)).every((x, i, a) => x > 0 && (i === 0 || x > a[i - 1]!))
    );
    check(
      "Planner gives an exact /check command per item, edition first",
      [1, 2, 3, 4, 5, 6].every((n) => picked.includes(`data-copy="/check ${plKey} ${n}"`)) && picked.includes("Do item 2, the exact edition, first.")
    );
    check(
      "Planner: a drafted plan is reused, an old scout's rank is never offered to /shortlist",
      picked.includes('data-copy="/shortlist 1"') && pl.includes('data-copy="/shortlist 2"') &&
        picked.includes('<strong>Next in Telegram:</strong> <code class="cmd">/shortlist 1</code>') &&
        (await planner(channelWs, `?book=${bookKey("Older Find", "Test Author")}`)).includes('<strong>Next in Telegram:</strong> <code class="cmd">/episode wt-ch-scout-01 #1</code>')
    );
    check(
      "Planner warns about an uncleared Full reading badge and names what is missing",
      picked.includes("Badge not cleared") && picked.includes("Do not publish this cover. 0 of 6") && picked.includes("No recording is on file.") &&
        picked.includes("The plan holds only an opening.") && picked.includes("dm’s own rule now says commentary only.") &&
        !picked.includes("proof-you")
    );
    check("Planner escapes drafts", picked.includes("&lt;img src=x") && !picked.includes("<img src=x"));
    check(
      "Planner flags what dm cannot do in stages 2 to 5",
      (picked.match(/dm can’t do this yet:/g) ?? []).length === 4 && (await (await get("/help", channelWs)).text()).includes("Needs a rebuild")
    );

    // Inside the book: what is on file, each point beside its quote, nothing claimed for the rest.
    {
      const { saveText, saveNotes } = await import("../src/book/store.js");
      const { splitChapters } = await import("../src/book/split.js");
      const { bookTexts, bookNotes } = await import("../src/db/schema.js");
      const inside = async (c = channelWs): Promise<{ status: number; body: string }> => {
        const r = await get(`/books/${plKey}/inside`, c);
        const b = await r.text();
        return { status: r.status, body: r.status === 200 ? b.slice(b.indexOf("<main"), b.indexOf("</main>")) : b };
      };
      check("inside a book: login first, own workspace only", (await get(`/books/${plKey}/inside`)).status === 302 && (await inside(cookie)).status === 404);
      check("no text on file reads as Missing, with the caption to send", (await inside()).body.includes("No text on file") && picked.includes(`data-copy="/book ${plKey}"`));
      const body = "He walked on slowly and said nothing at all. ".repeat(8);
      const text = `Chapter 1 <b>\n\n${body}\n\nChapter 2\n\n${body}`;
      recordCheck("audiobooks", { kind: "book", id: plKey }, { item: "edition", result: "ok", note: "1914 <i>H</i>", ...by });
      const { id } = saveText("audiobooks", plKey, { fileName: "<b>x.txt", text, editionNote: "1914 <i>H</i>", split: splitChapters(text) });
      saveNotes(id, 1, { points: [{ point: "He <u>walks</u>", quote: "He walked on <u>slowly" }, { point: "Slowly", quote: "He walked on slowly" }], dropped: 2 }, "m");
      const half = (await inside()).body;
      check(
        "a half-finished summary shows its quotes, what was dropped and what is missing, escaped",
        half.includes("He &lt;u&gt;walks&lt;/u&gt;") && half.includes("2 points dropped") && half.includes("Missing, not summarized yet") && half.includes("Missing, not made yet") && !/<u>|<b>x|<i>H/.test(half)
      );
      check("Planner shows how far the summary is", (await planner(channelWs, `?book=${plKey}`)).includes("1 of 2 chapters summarized"));
      saveNotes(id, 2, { points: [], dropped: 1 }, "m");
      saveNotes(id, 0, { overview: [{ point: "He <u>stays</u> quiet", chapter: 1, quote: "said nothing at all" }], concepts: [{ kind: "theme", name: "Silence", explanation: "He is quiet.", evidence: [{ chapter: 1, quote: "said nothing at all" }] }], dropped: 0 }, "m");
      const full = (await inside()).body;
      check("the full book in short is told with quotes, and can be presented", full.includes("The full book in short") && full.includes("He &lt;u&gt;stays&lt;/u&gt; quiet") && full.includes("data-present") && !half.includes("data-present"));
      const read = async (n: number | string, c = channelWs) => { const r = await get(`/books/${plKey}/read/${n}`, c); return { status: r.status, body: await r.text() }; };
      const page1 = (await read(1)).body;
      check(
        "the full book reads chapter by chapter, escaped, with quoted passages marked",
        !page1.includes('id="q-1"') && page1.includes('<mark id="q-2">He walked on slowly</mark>') && page1.includes("said nothing at all.") &&
          page1.includes("Chapter 1 &lt;b&gt;") && !page1.includes("<b>x") && page1.includes(`href="/books/${plKey}/read/2"`) && full.includes(`href="/books/${plKey}/read/1#q-1"`)
      );
      check(
        "the reader needs a login, its own workspace and a real chapter",
        (await get(`/books/${plKey}/read/1`)).status === 302 && (await read(1, cookie)).status === 404 && (await read(3)).status === 404 && (await read(0)).status === 404
      );
      const { chapterHtml } = await import("../src/web/reader.js");
      check(
        "reader keeps every word, joins wrapped lines, keeps verse and marks across line breaks",
        chapterHtml(`A long line of prose that was wrapped by the file at\nabout seventy <i>letters</i> here.\n\nshort verse\nline two\n\nLast.`, ["wrapped by the file at about seventy", "gone entirely from here"]) ===
          `<p>A long line of prose that was <mark id="q-1">wrapped by the file at\nabout seventy</mark> &lt;i&gt;letters&lt;/i&gt; here.</p>\n<p class="verse">short verse\nline two</p>\n<p>Last.</p>`
      );
      check(
        "core concepts link to their chapter, and empty groups say Missing",
        full.includes("<strong>Silence</strong>") && full.includes('href="#ch-1"') && full.includes("Missing, no point had a quote") && /<h3>Ideas<\/h3><p><span class="proof proof-missing"/.test(full) &&
          !full.includes("proof-you\"")
      );
      const { setReviewRoot } = await import("../src/checks/review.js");
      const sumDir = resolve("tenants", TENANT, "review-summary");
      mkdirSync(join(sumDir, "audiobooks"), { recursive: true });
      writeFileSync(join(sumDir, "audiobooks", "review-checks.yaml"), "script:\n  - id: a\n    check: Script one\nsummary:\n  - id: spot\n    check: Spot <b>check\n");
      setReviewRoot(sumDir);
      const { runCheck } = await import("../src/checks/checks.js");
      const listed = (await inside()).body;
      const said = runCheck("audiobooks", `${plKey} 8 read five passages`, "t");
      const reviewedOnce = (await inside()).body;
      saveNotes(id, 2, { points: [{ point: "P", quote: "said nothing at all" }], dropped: 0 }, "m");
      check(
        "your summary checks follow the script ones, and a redone chapter opens them again",
        listed.includes("8. Spot &lt;b&gt;check") && !listed.includes("Script one") && String(said).includes("Summary") && reviewedOnce.includes("read five passages") &&
          !(await inside()).body.includes("read five passages")
      );
      setReviewRoot();
      recordCheck("audiobooks", { kind: "book", id: plKey }, { item: "edition", result: "ok", note: "1951 Penguin", ...by });
      check("a changed edition is called out", (await inside()).body.includes("Edition changed"));
      await db.delete(bookNotes).where(eq(bookNotes.textId, id));
      await db.delete(bookTexts).where(eq(bookTexts.id, id));
      await db.delete(operatorChecks).where(eq(operatorChecks.subjectId, plKey));
    }

    // The operator's own script and cover checks, from a list this test controls.
    const { setReviewRoot } = await import("../src/checks/review.js");
    const listDir = resolve("tenants", TENANT, "review");
    const writeList = (text: string): void => {
      mkdirSync(join(listDir, "audiobooks"), { recursive: true });
      writeFileSync(join(listDir, "audiobooks", "review-checks.yaml"), text);
    };
    setReviewRoot(listDir);
    try {
      writeList(`script:\n  - id: names\n    check: "Names <b>right</b>"\n    how: Compare them\ncover:\n  - id: spacing\n    check: Nothing touches\n`);
      const own = await planner(channelWs, `?book=${plKey}`);
      check(
        "Planner lists your own script and cover checks, escaped, with commands and the file to edit",
        own.includes("7. Names &lt;b&gt;right&lt;/b&gt;") && own.includes(`data-copy="/check ${plKey} 7"`) && own.includes(`data-copy="/check ${plKey} 8"`) &&
          own.includes("tenants/audiobooks/review-checks.yaml") && own.includes("0 of 1 checked by you") && !own.includes("<b>right")
      );
      const target = { kind: "book" as const, id: plKey };
      recordCheck("audiobooks", target, { item: "script:wt-pl-plan:names", result: "ok", note: "compared all", ...by });
      recordCheck("audiobooks", target, { item: "cover:wt-pl-plan:spacing", result: "problem", note: "lines touch", ...by });
      const reviewed = await planner(channelWs, `?book=${plKey}`);
      check(
        "Planner: a reviewed script is verified by you; a cover problem never counts as a rights problem",
        reviewed.includes("1 item checked by you") && reviewed.includes("compared all") && reviewed.includes("lines touch") &&
          reviewed.includes("0 of 6 checked by you") && !reviewed.includes("You found a problem:") && order(await planner(channelWs), ["Plan Me", "Fresh Find"])
      );
      check("an uncleared badge still shows over cover checks", reviewed.includes('Badge not cleared</span></h2>'));
      writeList("script:\n  - id: pace\n    check: The pace is calm\n");
      const edited = await planner(channelWs, `?book=${plKey}`);
      check("Planner shows an edited list on the next load", edited.includes("7. The pace is calm") && !edited.includes("Names &lt;b&gt;") && edited.includes("None listed. Add your own in"));
      writeList("script:\n  - id: a\n    check: One of them\n  - id: a\n    check: Two of them\n");
      const broken = await planner(channelWs, `?book=${plKey}`);
      check("Planner says why a broken list is off and keeps the rights checks", broken.includes("List not readable") && broken.includes("is used twice") && broken.includes(`data-copy="/check ${plKey} 6"`));
    } finally {
      setReviewRoot();
      await db.delete(operatorChecks).where(eq(operatorChecks.subjectId, plKey));
    }

    const pulseOf = async (): Promise<string> => ((await (await get("/api/pulse", channelWs)).json()) as { sig: string }).sig;
    const quiet = await pulseOf();
    const unkKey = bookKey("မြန်မာဝတ္ထု", "Modern Author");
    recordCheck("audiobooks", { kind: "book", id: unkKey }, { item: "translator", result: "problem", note: "in copyright", ...by });
    check("pulse changes when a check is recorded", (await pulseOf()) !== quiet);
    const demoted = await planner(channelWs);
    check(
      "a problem moves a book to the end, with no command",
      order(demoted, ["Old Burmese Classic", "Plan Me", "Older Find", "မြန်မာဝတ္ထု"]) &&
        demoted.includes("You found a problem: Translator’s rights.")
    );
    const todayAfter = await (await get("/", channelWs)).text();
    check("Today and the Planner agree on the active book", todayAfter.includes("Can you narrate Old Burmese Classic?") && demoted.includes('<h2 class="bookname">Old Burmese Classic</h2>'));
    check("Planner: an edition check sets the text to read from", await (async () => {
      recordCheck("audiobooks", { kind: "book", id: plKey }, { item: "edition", result: "ok", note: "1914 Heinemann", ...by });
      const b = await planner(channelWs, `?book=${plKey}`);
      return b.includes("<strong>Text you will read from</strong>: 1914 Heinemann") && b.includes("Changing the edition reopens items 3, 4 and 5.") && !b.includes(`data-copy="/check ${plKey} 2"`);
    })());
    for (const k of [unkKey, plKey]) await db.delete(operatorChecks).where(eq(operatorChecks.subjectId, k));

    await db.update(books).set({ stage: "shortlisted" }).where(eq(books.id, "bk-wt-unk"));
    await db.insert(books).values({
      id: "bk-wt-plan", tenantSlug: "audiobooks", title: "Plan Me", author: "Test Author", rightsJson: "{}", stage: "shortlisted",
      sourceUrl: "https://example.org/t", scoutRank: 1, jobId: "wt-ch-scout-01", createdAt: new Date(NOW), updatedAt: new Date(NOW),
    });
    check("a shortlisted book with a plan moves on without paying for another", (await planner(channelWs, `?book=${plKey}`)).includes('data-copy="/stage bk-wt-plan episode_plan"'));
    await db.update(books).set({ stage: "published" }).where(eq(books.id, "bk-wt-plan"));
    const pub = await planner(channelWs, `?book=${plKey}`);
    check("a published stage is the operator's record, not proof", pub.includes("not proof that anything went live") && pub.includes("Recorded or published"));
    await db.delete(books).where(eq(books.id, "bk-wt-plan"));
    await db.update(books).set({ stage: "episode_plan" }).where(eq(books.id, "bk-wt-unk"));

    await db.insert(jobs).values({
      id: "wt-pl-appr", tenantSlug: TENANT, type: "create", prompt: "Approved, not out", status: "approved", createdAt: new Date(NOW), updatedAt: new Date(NOW),
    });
    const co = await planner(cookie);
    await db.delete(jobs).where(eq(jobs.id, "wt-pl-appr"));
    check(
      "company Planner: drafts, then unpublished posts, then scheduled topics; no books",
      co.indexOf(`/jobs/${CREATE_JOB}`) > 0 && co.indexOf('data-copy="/retry wt-pl-appr"') > co.indexOf(`/jobs/${CREATE_JOB}`) &&
        co.indexOf("Scheduled topics") > co.indexOf("/retry wt-pl-appr") && co.includes("Stale topic that failed") &&
        !co.includes("Old Burmese Classic") && !co.includes("Rights and edition")
    );
    check("channel Planner never shows company posts", !pl.includes(CREATE_JOB));
    check(
      "Planner: another workspace's or unknown book → 404",
      (await get(`/planner?book=${plKey}`, cookie)).status === 404 && (await get("/planner?book=%3Cscript%3E", channelWs)).status === 404
    );
    check("Planner is read-only", !/<form|method="post"/i.test(pl + picked + co));
    for (const id of ["wt-pl-old", "wt-pl-new", "wt-pl-plan"]) await db.delete(dossiers).where(eq(dossiers.id, id));
    rmSync(coverDir, { recursive: true, force: true });
    check(
      "a scout page never repeats the AI's own \"verified\"",
      repScout!.includes("(AI note, unverified)") && !repScout!.includes("(verified)")
    );

    // 8c. Phase 1 link-crawl test: every internal href on seeded pages returns 200.
    const crawl = async (wsCookie: string, startPaths: string[], label: string): Promise<void> => {
      const seen = new Set<string>();
      const broken: string[] = [];
      for (const p of startPaths) {
        const resp = await get(p, wsCookie);
        if (resp.status !== 200) {
          broken.push(`${p}→${resp.status}`);
          continue;
        }
        const body = await resp.text();
        for (const m of body.matchAll(/href="(\/[^"#]*)"/g)) {
          const href = m[1]!;
          if (
            seen.has(href) ||
            href === "/logout" ||
            href.startsWith("/workspace/") ||
            href.endsWith("/pdf")
          ) {
            continue;
          }
          seen.add(href);
          const r = await get(href, wsCookie);
          if (r.status !== 200) broken.push(`${href}→${r.status}`);
        }
      }
      check(
        `link crawl (${label}): ${seen.size} internal links all 200`,
        broken.length === 0,
        broken.join(", ")
      );
    };
    await crawl(cookie, ["/", "/planner", "/library", "/jobs", "/intel", "/help"], "web-test");
    await crawl(channelWs, ["/", "/planner", "/library", "/books", "/jobs", "/intel", "/help"], "audiobooks");

    // 8d. Client script + the two endpoints it calls.
    const appJs = await get("/static/app.js", cookie);
    check(
      "app.js is served as JavaScript to a session",
      appJs.status === 200 &&
        (appJs.headers.get("content-type") ?? "").startsWith("text/javascript") &&
        (await appJs.text()).includes("/api/pulse"),
      `status ${appJs.status}`
    );
    const anonApi = await Promise.all(["/api/pulse", "/api/search"].map((p) => get(p)));
    check("api without a session → 401", anonApi.every((r) => r.status === 401));

    const sigOf = async (): Promise<string> =>
      ((await (await get("/api/pulse", cookie)).json()) as { sig: string }).sig;
    const sig = await sigOf();
    const todayNow = await (await get("/", cookie)).text();
    check("Today embeds the same signature /api/pulse returns", todayNow.includes(`data-sig="${sig}"`), sig);
    // Flip the review flag from whatever earlier checks left, then restore it.
    const [before] = await db
      .select({ reviewedAt: dossiers.reviewedAt })
      .from(dossiers)
      .where(eq(dossiers.id, DOSSIER_ID));
    const setReviewed = (at: Date | null) =>
      db.update(dossiers).set({ reviewedAt: at }).where(eq(dossiers.id, DOSSIER_ID));
    await setReviewed(before?.reviewedAt ? null : new Date());
    const sigFlipped = await sigOf();
    await setReviewed(before?.reviewedAt ?? null);
    check("pulse changes when a review flag changes", sigFlipped !== sig && (await sigOf()) === sig);

    type Hit = { t: string; k: string; h: string };
    const searchFor = async (c: string): Promise<Hit[]> =>
      ((await (await get("/api/search", c)).json()) as { items: Hit[] }).items;
    const ownHits = await searchFor(cookie);
    const channelHits = await searchFor(channelWs);
    check(
      "search covers library, research and jobs",
      [`/dossiers/${DOSSIER_ID}`, `/research/${BRIEF_ID}`, `/jobs/${CREATE_JOB}`].every((h) =>
        ownHits.some((i) => i.h === h)
      )
    );
    check(
      "search never crosses workspaces; books only in a channel",
      channelHits.some((i) => i.k === "Book") &&
        !ownHits.some((i) => i.k === "Book") &&
        !channelHits.some((i) => ownHits.some((o) => o.h === i.h))
    );
    const badHits: string[] = [];
    for (const [hits, c] of [[ownHits, cookie], [channelHits, channelWs]] as const) {
      for (const h of new Set(hits.map((i) => i.h))) {
        const r = await get(h, c);
        if (r.status !== 200) badHits.push(`${h}→${r.status}`);
      }
    }
    check("every search result opens", badHits.length === 0, badHits.join(", "));
    check(
      "detail page has Present mode, slides and Markdown copy",
      presentBody.includes("data-present") &&
        presentBody.includes("data-slide") &&
        presentBody.includes('data-copy-from="#md-src"')
    );

    // 8e. Help: written sections, cited files exist, runtime state is live.
    const guideHtml = async (c: string): Promise<string> => (await get("/help", c)).text();
    const guideAnon = await get("/help");
    check("/help without a session → login", guideAnon.status === 302, `status ${guideAnon.status}`);
    const guide = await guideHtml(cookie);
    check(
      "Help has its sections as slides, with a diagram for each workspace",
      ['id="use"', 'id="labels"', 'id="proof"', 'id="pages"', 'id="limits"', 'id="now"'].every((h) => guide.includes(h)) &&
        guide.includes("data-present") && (guide.match(/data-slide/g) ?? []).length === 5 && (guide.match(/class="flow"/g) ?? []).length === 2 &&
        guide.includes("How a claim in a post is checked") && (await guideHtml(channelWs)).includes("Where a summary point comes from")
    );
    check(
      "Help is in the nav, active on its own page only",
      guide.includes('<a href="/help" class="on">Help</a>') &&
        todayNow.includes('<a href="/help">Help</a>')
    );
    check("Help is read-only", !/<form|method="post"/i.test(guide));
    const cited = [...guide.matchAll(/<code class="mono">([^<]+)<\/code>/g)].map((m) => m[1]!);
    const gone = cited.filter((f) => !existsSync(f));
    check("every file Help cites exists", cited.length >= 15 && gone.length === 0, gone.join(", "));

    const saved = { mode: env.PUBLISHER, page: env.META_PAGE_ID, token: env.META_ACCESS_TOKEN };
    Object.assign(env, { PUBLISHER: "dryrun", META_PAGE_ID: "p", META_ACCESS_TOKEN: "guide-secret-token" });
    const dryGuide = await guideHtml(cookie);
    env.PUBLISHER = "live";
    const liveGuide = await guideHtml(cookie);
    Object.assign(env, { PUBLISHER: saved.mode, META_PAGE_ID: saved.page, META_ACCESS_TOKEN: saved.token });
    check(
      "Help follows the real PUBLISHER mode and connected channels",
      dryGuide.includes("<strong>dryrun</strong>") &&
        dryGuide.includes("Connected, off in dryrun mode") &&
        !dryGuide.includes("Will post") &&
        liveGuide.includes("<strong>live</strong>") &&
        liveGuide.includes("Will post")
    );
    check("Help never prints a token", !(dryGuide + liveGuide).includes("guide-secret-token"));

    const countOf = (body: string, key: string): number =>
      Number(body.match(new RegExp(`data-count="${key}"><span[^>]*>(\\d+)<`))?.[1] ?? NaN);
    const channelBefore = await guideHtml(channelWs);
    const extra = (id: string, status: "failed" | "running", updatedAt: Date) => ({
      id, tenantSlug: TENANT, type: "research" as const, prompt: id, status, createdAt: updatedAt, updatedAt,
    });
    await db.insert(jobs).values([
      extra("wt-guide-failed", "failed", new Date()),
      extra("wt-guide-cut", "running", new Date(0)), // left over from an earlier run
      extra("wt-guide-now", "running", new Date()), // genuinely in progress
    ]);
    const after = await guideHtml(cookie);
    const channelAfter = await guideHtml(channelWs);
    for (const id of ["wt-guide-failed", "wt-guide-cut", "wt-guide-now"]) {
      await db.delete(jobs).where(eq(jobs.id, id));
    }
    check(
      "Help counts failed and interrupted jobs, not ones in progress",
      countOf(after, "failed") === countOf(guide, "failed") + 1 &&
        countOf(after, "interrupted") === countOf(guide, "interrupted") + 1,
      `${countOf(guide, "failed")}→${countOf(after, "failed")}, ${countOf(guide, "interrupted")}→${countOf(after, "interrupted")}`
    );
    check(
      "Help job counts stay in their workspace",
      ["failed", "interrupted"].every((k) => countOf(channelBefore, k) === countOf(channelAfter, k))
    );

    // 8f. Only a quoted passage counts. A list of pages does not, even when an
    // older post was stored as grounded on nothing more than that.
    const at = new Date();
    const bare = { ...brief, topic: "Unsourced topic", sources: [], findings: [], sourceNote: "4 web searches failed (Tavily 401)." };
    const pagesOnly = { ...brief, topic: "Pages only", findings: [] };
    const job = (id: string, type: "research" | "create", output: unknown, input: unknown = null) => ({
      id, tenantSlug: TENANT, type, prompt: id, status: "completed" as const, inputJson: JSON.stringify(input),
      outputJson: JSON.stringify(output), createdAt: at, updatedAt: at,
    });
    await db.insert(jobs).values([
      job("wt-bare-res", "research", bare),
      job("wt-pages-res", "research", pagesOnly),
      job("wt-bare-post", "create", pkg, { researchJobId: "wt-bare-res" }),
      job("wt-pages-post", "create", pkg, { researchJobId: "wt-pages-res" }),
      job("wt-good-post", "create", pkg, { researchJobId: RESEARCH_JOB }),
      {
        ...job(
          "wt-claims-post",
          "create",
          { ...pkg, channels: [{ channel: "x", caption: "We built Golden Duck <b>fast</b>. It saves 62%." }] },
          { researchJobId: RESEARCH_JOB }
        ),
        status: "awaiting_approval" as const,
        createdAt: new Date(at.getTime() + 60_000),
      },
    ]);
    await db.insert(researchBriefs).values([
      { id: "wt-bare-brief", jobId: "wt-bare-res", topic: bare.topic, briefJson: JSON.stringify(bare), createdAt: at },
      { id: "wt-pages-brief", jobId: "wt-pages-res", topic: pagesOnly.topic, briefJson: JSON.stringify(pagesOnly), createdAt: at },
    ]);
    const page = async (p: string): Promise<string> => (await get(p, cookie)).text();
    const [bareBrief, bareResJob, pagesBrief, barePost, pagesPost, goodPost, briefList, lib, goodBrief] = await Promise.all(
      ["/research/wt-bare-brief", "/jobs/wt-bare-res", "/research/wt-pages-brief", "/jobs/wt-bare-post", "/jobs/wt-pages-post", "/jobs/wt-good-post", "/research", "/library", `/research/${BRIEF_ID}`].map(page)
    );
    const [claimsPost, claimsToday] = await Promise.all(["/jobs/wt-claims-post", "/"].map(page));
    const { recordCheck: recordPost } = await import("../src/checks/checks.js");
    const { operatorChecks: checkRows } = await import("../src/db/schema.js");
    recordPost(TENANT, { kind: "post", id: "wt-claims-post" }, { item: "number:62%", result: "ok", note: "Client report", checkedBy: "1" });
    const [checkedPost, checkedToday] = await Promise.all(["/jobs/wt-claims-post", "/"].map(page));
    await db.delete(checkRows).where(eq(checkRows.subjectId, "wt-claims-post"));
    await db.delete(jobs).where(eq(jobs.id, "wt-claims-post"));
    check(
      "a checked claim shows as verified by the operator, the other stays open",
      /Verified by you<\/span><div><p><strong>\d\. 62%<\/strong>: Client report/.test(checkedPost!) &&
        checkedPost!.includes('data-copy="/check wt-claims-post"') &&
        checkedToday!.includes("Checked by you: “62%”.") &&
        checkedToday!.includes("Golden Duck</strong>. It reads like a client")
    );
    check(
      "post page checks each number and client name, escaped",
      /<strong>\d\. 62%<\/strong>\. It is in no quote/.test(claimsPost!) &&
        /<strong>\d\. Golden Duck<\/strong>\. It reads like a client/.test(claimsPost!) &&
        claimsPost!.includes("&lt;b&gt;fast&lt;/b&gt;") &&
        !claimsPost!.includes("<b>fast</b>")
    );
    check(
      "a matched number shows its quote and is not called verified",
      claimsPost!.includes("<strong>five days</strong>. The same number is in a saved quote. “a fixed price for five days”") &&
        claimsPost!.includes("Only the number was matched.") &&
        !claimsPost!.slice(claimsPost!.indexOf("<main"), claimsPost!.indexOf("</main>")).includes("proof-you")
    );
    check(
      "Today names what has no source, and what dm did not check",
      claimsToday!.includes(" 62%</strong>") &&
        claimsToday!.includes(" Golden Duck</strong>") &&
        claimsToday!.includes("dm compares only numbers and client names.")
    );
    for (const id of ["wt-bare-brief", "wt-pages-brief"]) await db.delete(researchBriefs).where(eq(researchBriefs.id, id));
    for (const id of ["wt-bare-res", "wt-pages-res", "wt-bare-post", "wt-pages-post", "wt-good-post"]) {
      await db.delete(jobs).where(eq(jobs.id, id));
    }
    check(
      "brief without sources warns, with the reason",
      [bareBrief!, bareResJob!].every((b) => b.includes("<strong>No quoted sources.</strong>") && b.includes("Tavily 401"))
    );
    check(
      "a bare list of pages is not a quoted source",
      pagesBrief!.includes("<strong>No quoted sources.</strong>") && pagesBrief!.includes("lists 1 web page, but quotes none")
    );
    check("post on unsourced research says so, with the reason", barePost!.includes("has no sources.") && barePost!.includes("Tavily 401"));
    check(
      "a stored grounded flag cannot override missing quotes",
      pagesPost!.includes("lists 1 web page but quotes none of them") && !pagesPost!.includes("<dt>grounded</dt>")
    );
    check("post on quoted research says what was quoted", goodPost!.includes("has 1 claim with a quote, from 1 site"));
    check(
      "lists mark briefs without quotes",
      briefList!.includes("Quotes missing") && briefList!.includes("Quoted from source") && lib!.includes("Quotes missing")
    );
    check("sourced brief carries no warning", !goodBrief!.includes("No quoted sources."));

    // 9. Assets: served inside OUTPUT_ROOT, blocked outside it.
    const png = await get(`/assets/${assetRel.split("\\").join("/")}`, cookie);
    check("asset inside OUTPUT_ROOT → 200 png", png.status === 200 && (png.headers.get("content-type") ?? "") === "image/png", `status ${png.status}`);

    const traversal = await get("/assets/%2e%2e%2f%2e%2e%2f.env", cookie);
    check("path traversal → 403", traversal.status === 403, `status ${traversal.status}`);
    // `%2e%2e/` is a dot-segment, so the URL parser removes it before the
    // handler runs — it must never reach the filesystem either way.
    const traversal2 = await get("/assets/%2e%2e/%2e%2e/.env", cookie);
    const traversal2Body = await traversal2.text();
    check(
      "path traversal (dot-segment) blocked",
      (traversal2.status === 403 || traversal2.status === 404) && !traversal2Body.includes("TELEGRAM_BOT_TOKEN"),
      `status ${traversal2.status}`
    );
    const missingAsset = await get("/assets/nope/nothing.png", cookie);
    check("missing asset → 404", missingAsset.status === 404, `status ${missingAsset.status}`);

    // 10. Assets never work without a session.
    const anonAsset = await get(`/assets/${assetRel.split("\\").join("/")}`);
    check("asset without session → 401", anonAsset.status === 401, `status ${anonAsset.status}`);

    // 11. Logout clears the session.
    const out = await get("/logout", cookie);
    const afterOut = await get("/", out.headers.get("set-cookie")?.split(";")[0]);
    check("logout → 302 then back to login", out.status === 302 && afterOut.status === 200 && (await afterOut.text()).includes("Password"));

    // 12. Dashboard disabled must not change what Elastic Beanstalk sees.
    const realPassword = env.DASHBOARD_PASSWORD;
    try {
      env.DASHBOARD_PASSWORD = "";
      const ebRoot = await fetch(`${base}/`);
      const ebJson = (await ebRoot.json()) as Record<string, unknown>;
      check(
        "dashboard off → / still 200 JSON for EB",
        ebRoot.status === 200 && ebJson.ok === true,
        `status ${ebRoot.status}`
      );
      const ebDash = await get("/jobs");
      check("dashboard off → routes 404", ebDash.status === 404, `status ${ebDash.status}`);
    } finally {
      env.DASHBOARD_PASSWORD = realPassword;
    }

    // 13. Brute-force throttle (last: it poisons the counter for 10 minutes).
    let last = 0;
    for (let i = 0; i < 11; i++) last = (await postLogin("nope")).status;
    check("11th wrong password inside the window → 429", last === 429, `status ${last}`);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(resolve(process.env.OUTPUT_DIR ?? "output", TENANT, "wt-create-01"), {
      recursive: true,
      force: true,
    });
    // Phase C fixture: never leave a fake workspace on disk for the bot.
    rmSync(join("tenants", TENANT), { recursive: true, force: true });
    await db.delete(books);
  }

  console.log(`\n🌐 WEB TEST ${failed === 0 ? "PASSED" : "FAILED"} — ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error("web test crashed:", err);
  process.exit(1);
});
