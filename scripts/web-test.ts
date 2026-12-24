/**
 * Web dashboard test: boots the real HTTP handler against an isolated
 * database seeded with fixtures, then asserts the routes, the auth gate and
 * the path-traversal guard end to end. No bot, no LLM, no network.
 */
import "./web-env.js";
import { createServer } from "node:http";
import { eq } from "drizzle-orm";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { AddressInfo } from "node:net";
import { initDb, db } from "../src/db/client.js";
import { approvals, books, budgetAlerts, dossiers, jobs, llmUsage, publications, researchBriefs, tenants } from "../src/db/schema.js";
import { createHandler } from "../src/web/server.js";
import { SESSION_COOKIE } from "../src/web/auth.js";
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
      "authenticated / → today briefing with approval headline",
      home.status === 200 && homeBody.includes("waiting for your approval")
    );
    check("overview shows the seeded failed job", homeBody.includes("Failed job with"));

    // 5b. Phase C: factory strip, library strip, cost + budget lines.
    check(
      "factory strip lists the standing topic with its cadence",
      homeBody.includes("Research design sprint pricing") && homeBody.includes("research · weekly"),
      "topic row"
    );
    check(
      "factory strip reports the failed run honestly",
      homeBody.includes("Stale topic that failed") &&
        /class="st-fail"[^>]*>failed/.test(homeBody),
      "failed status chip"
    );
    check(
      "factory strip shows the next run window",
      homeBody.includes("next") && /class="tp-next">next <time[^>]*>in \d+ (minute|hour|day|month)s?/.test(homeBody),
      "next-run column uses a future tense, not 'just now'"
    );
    check(
      "New in your Library lists this workspace's dossier",
      homeBody.includes("New in your Library") && homeBody.includes(`/library/${DOSSIER_ID}`),
      "library strip"
    );
    check(
      "cost line reports priced month-to-date spend",
      homeBody.includes("$400.00") && homeBody.includes("month to date"),
      "cost line"
    );
    check(
      "budget line shows the cap and the share used",
      homeBody.includes("Budget $1000.00/month") && homeBody.includes("40% used"),
      "budget line"
    );
    check(
      "needs-you includes the unreviewed Burmese dossier with its command",
      homeBody.includes(`/reviewed ${DOSSIER_ID}`) &&
        homeBody.includes("Draft: needs narrator review"),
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
        libraryBody.includes("Episode plan"),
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
      "dossier detail shows reliability panel and thin warning for 1-domain fixture",
      presentBody.includes("Reliability.") &&
        presentBody.includes("1 independent domain") &&
        presentBody.includes("Thin — not presentation-ready")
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
      "Today's counts are scoped — no needs-you items from the other workspace",
      !(await homeOther.text()).includes("waiting for your approval")
    );
    const libOther = await get("/library", other);
    check("/library scoped to the workspace", !(await libOther.text()).includes("မြန်မာစာအုပ်"));
    const libChannel = await (await get("/library", channelWs)).text();
    check(
      "channel /library shows copyable next commands",
      libChannel.includes("Next step") &&
        libChannel.includes("/reviewed ch-dos-wt-01") &&
        libChannel.includes("/episode wt-ch-scout-01 #1") &&
        libChannel.includes("navigator.clipboard.writeText")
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

    // 8b. Phase D: Book Shelf auth, workspace gate, scoping, escaping.
    const anonShelf = await get("/shelf");
    check(
      "/shelf without session → redirected to login",
      anonShelf.status === 302 && (anonShelf.headers.get("location") ?? "").startsWith("/"),
      `status ${anonShelf.status}`
    );

    const coShelf = await get("/shelf", other);
    check("/shelf in company workspace → 404", coShelf.status === 404, `status ${coShelf.status}`);
    const coNav = await (await get("/", other)).text();
    check("company workspace nav omits Shelf link", !coNav.includes('href="/shelf"'));

    const chShelf = await get("/shelf", channelWs);
    const chShelfBody = await chShelf.text();
    check("/shelf in channel workspace → 200", chShelf.status === 200, `status ${chShelf.status}`);
    check("channel workspace nav shows Shelf link", chShelfBody.includes('href="/shelf"'));
    check(
      "/shelf groups by stage and shows rights badges",
      chShelfBody.includes("Shortlisted") &&
        chShelfBody.includes("Episode plan") &&
        chShelfBody.includes("full reading eligible") &&
        chShelfBody.includes("commentary only")
    );
    check(
      "/shelf shows scout rank and copyable command",
      chShelfBody.includes("#1") &&
        chShelfBody.includes("/stage bk-wt-pd episode_plan") &&
        chShelfBody.includes("navigator.clipboard.writeText")
    );
    check(
      "/shelf escapes HTML, renders Burmese, and scopes by workspace",
      !chShelfBody.includes("<script>alert(1)</script>") &&
        chShelfBody.includes("မြန်မာဝတ္ထု") &&
        !chShelfBody.includes("Company-Only Book")
    );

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
