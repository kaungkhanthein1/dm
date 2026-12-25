/**
 * Web dashboard test: boots the real HTTP handler against an isolated
 * database seeded with fixtures, then asserts the routes, the auth gate and
 * the path-traversal guard end to end. No bot, no LLM, no network.
 */
import "./web-env.js";
import { createServer } from "node:http";
import { eq } from "drizzle-orm";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { AddressInfo } from "node:net";
import { initDb, db } from "../src/db/client.js";
import { approvals, books, budgetAlerts, dossiers, jobs, llmUsage, publications, researchBriefs, tenants } from "../src/db/schema.js";
import { newEdits, readEdits } from "../src/pack/edits.js";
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

/** Your pages, against a stand-in for Facebook and for the Keychain. Leaves the decisions as they were. */
async function connectChecks(x: { dir: string; print: string; token: string; main: (p: string) => Promise<string>; post: (p: string, f: Record<string, string>) => Promise<Response>; coWs: string; base: string }): Promise<void> {
  const { useSecretStore, secrets } = await import("../src/connect/secrets.js");
  const real = secrets();
  const kept = new Map<string, string>();
  const saved = { mode: env.PUBLISHER, graph: env.META_GRAPH_BASE_URL };
  const logFile = join(x.dir, "log.jsonl");
  const before = readFileSync(logFile, "utf8");
  const pagesFile = join(x.dir, "..", "pages.json");
  rmSync(pagesFile, { force: true });
  const SECRET = "0123456789abcdef0123456789abcdef";
  let answer: "ok" | "refuse" | "cut" = "ok";
  let pages = [{ id: "11", name: "Page <one>", access_token: "page-token-1", tasks: ["CREATE_CONTENT"] }, { id: "22", name: "Page two", access_token: "page-token-2", tasks: ["CREATE_CONTENT"] }, { id: "33", name: "Only reads", access_token: "t3", tasks: ["ANALYZE"] }];
  const sent: string[] = [];
  const graph = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    let body = "";
    req.setEncoding("latin1").on("data", (d: string) => (body += d)).on("end", () => {
      const say = (o: object, code = 200): void => void res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(o));
      if (u.pathname.endsWith("/oauth/access_token")) return say({ access_token: u.searchParams.get("grant_type") ? "long" : "short" });
      if (u.pathname.endsWith("/me/accounts")) return say({ data: pages });
      if (u.pathname.endsWith("/photos")) {
        if (answer === "refuse") return say({ error: { message: "No <b>permission</b>", code: 200 } }, 403);
        sent.push(body);
        return answer === "cut" ? void req.socket.destroy() : say({ id: "5", post_id: "11_5" });
      }
      say({ permalink_url: "https://www.facebook.com/11/posts/5" });
    });
  });
  await new Promise<void>((r) => graph.listen(0, "127.0.0.1", r));
  const local = x.base.replace("127.0.0.1", "localhost");
  const localPost = (path: string, f: Record<string, string>): Promise<Response> => fetch(local + path, { method: "POST", redirect: "manual", body: new URLSearchParams({ token: x.token, ...f }), headers: { cookie: x.coWs } });
  const signIn = async (): Promise<Response> => {
    const go = await localPost("/connect/facebook/start", { app: "1234567890", secret: SECRET });
    return fetch(`${local}/connect/facebook/back?code=c&state=${new URL(go.headers.get("location")!).searchParams.get("state")}`, { redirect: "manual", headers: { cookie: x.coWs } });
  };
  const postNow = (): Promise<Response> => x.post("/connect/facebook/post", { token: x.token, story: "wt-story", print: x.print });
  try {
    Object.assign(env, { PUBLISHER: "live", META_GRAPH_BASE_URL: `http://127.0.0.1:${(graph.address() as AddressInfo).port}/v23.0` });
    useSecretStore({ get: async (k) => kept.get(k) ?? null, set: async (k, v) => void kept.set(k, v), remove: async (k) => void kept.delete(k) });
    const empty = await x.main("/connect");
    check("Your pages lists every platform, and how to make each page", ["Create your Page", "Create your account", "Create your company page", "Create your company profile"].every((t) => empty.includes(t)) && !empty.includes("App secret"));
    const wrong = await x.post("/connect/facebook/address", { token: x.token, address: "https://facebook.com.evil.example/shop" });
    const script = await x.post("/connect/facebook/address", { token: x.token, address: "javascript:alert(1)//facebook.com/x" });
    const forged = await x.post("/connect/facebook/address", { address: "https://facebook.com/shop" });
    check("only a real address on that platform is kept, from this page's own form", wrong.status === 400 && script.status === 400 && forged.status === 403 && !existsSync(pagesFile));
    await x.post("/connect/facebook/address", { token: x.token, address: "facebook.com/wt-shop?ref=abc" });
    check("an added page is linked from Ready to post", (await x.main("/ready")).includes('href="https://www.facebook.com/wt-shop"') || (await x.main("/ready")).includes('href="https://facebook.com/wt-shop"'));
    check("connecting is offered only on this Mac", !(await x.main("/connect")).includes("App secret") && (await (await fetch(`${local}/connect`, { headers: { cookie: x.coWs } })).text()).includes(`${local}/connect/facebook/back`) && (await x.post("/connect/facebook/start", { token: x.token, app: "1234567890", secret: SECRET })).status === 409);

    const go = new URL((await localPost("/connect/facebook/start", { app: "1234567890", secret: SECRET })).headers.get("location")!);
    check("you sign in on Facebook's own page, and the secret is not in its address", go.origin === "https://www.facebook.com" && go.searchParams.get("redirect_uri") === `${local}/connect/facebook/back` && !go.href.includes(SECRET));
    const stranger = await fetch(`${local}/connect/facebook/back?code=c&state=made-up`, { redirect: "manual", headers: { cookie: x.coWs } });
    check("a sign-in that did not start here is refused", stranger.status === 502 && (await postNow()).status === 409 && sent.length === 0);
    await signIn();
    const pick = await (await fetch(`${local}/connect`, { headers: { cookie: x.coWs } })).text();
    await x.post("/connect/facebook/choose", { token: x.token, page: "11" });
    const on = await x.main("/connect");
    check("with several Pages you choose one, and only from those you may post to", pick.includes("Page &lt;one&gt;") && pick.includes("Page two") && !pick.includes("Only reads") && on.includes("dm can post to Page &lt;one&gt;"));
    check("the secret and the access are on no page and in no file", ![pick, on, readFileSync(pagesFile, "utf8")].some((t) => t.includes(SECRET) || t.includes("page-token")) && kept.size === 2);

    env.PUBLISHER = "dryrun";
    const off = await postNow();
    check("PUBLISHER=dryrun turns posting off", off.status === 409 && (await off.text()).includes("Posting is switched off") && !(await x.main("/ready")).includes("/connect/facebook/post") && sent.length === 0);
    env.PUBLISHER = "live";
    check("a connected Page gets a button on each approved post", (await x.main("/ready")).includes("Post to Page &lt;one&gt; now"));
    check("a post that changed is not sent", (await x.post("/connect/facebook/post", { token: x.token, story: "wt-story", print: "old" })).status === 409 && (await x.post("/connect/facebook/post", { story: "wt-story", print: x.print })).status === 403 && sent.length === 0);
    answer = "refuse";
    const no = await postNow();
    check("Facebook's own reason is shown when it refuses", no.status === 502 && (await no.text()).includes("No &lt;b&gt;permission&lt;/b&gt;") && readFileSync(logFile, "utf8") === before);
    answer = "cut";
    const cut = await postNow();
    check("a lost answer says to look at the Page before trying again", (await cut.text()).includes("Look at your Page first") && readFileSync(logFile, "utf8") === before);
    answer = "ok";
    sent.length = 0;
    const both = await Promise.all([postNow(), postNow()]);
    const again = await postNow();
    check("pressing twice posts once, with the approved words and picture", both.map((r) => r.status).sort().join() === "302,409" && again.status === 409 && sent.length === 1 && sent[0]!.includes("Hello <i>you</i>") && sent[0]!.includes("PNG") && sent[0]!.includes("appsecret_proof"));
    check("a post dm made is marked, with a link to it", (await x.main("/stories/wt-story/facebook")).includes('href="https://www.facebook.com/11/posts/5"') && (await x.main("/ready")).includes("Nothing is waiting to be posted."));
    await x.post("/connect/facebook/off", { token: x.token });
    check("Disconnect forgets the access and the secret", kept.size === 0 && !(await x.main("/connect")).includes("dm can post to"));
    pages = [pages[2]!];
    check("without a Page you may post to, it says to create one", (await (await signIn()).text()).includes("Create your Page first"));
  } finally {
    Object.assign(env, { PUBLISHER: saved.mode, META_GRAPH_BASE_URL: saved.graph });
    useSecretStore(real);
    writeFileSync(logFile, before);
    rmSync(pagesFile, { force: true });
    await new Promise<void>((r) => graph.close(() => r()));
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
      "authenticated / → the Desk leads with the waiting draft",
      home.status === 200 && homeBody.includes("Your next decision, 1 of 1 draft waiting")
    );
    check(
      "The Desk counts failures but leaves the errors to Activity",
      homeBody.includes("2 failed jobs are in") && !homeBody.includes("LLM 429")
    );
    check(
      "The Desk shows quotes behind the research, and the post itself as unverified",
      homeBody.includes("has 1 claim with a quote, from 1 site") && homeBody.includes("Everything else the post says.")
    );

    // 5b. Phase 1 product pass: Today keeps Latest; Activity (/jobs) holds
    // Factory schedule, cost + budget lines, and system health.
    check(
      "the Desk counts what waits after the decision, and lists none of it",
      homeBody.includes("After that") && /<a href="\/library">\d+ research drafts?<\/a> with something open/.test(homeBody) &&
        !homeBody.includes('class="row"'),
      "After that"
    );
    check(
      "The Desk omits operator-only Factory/cost/sysline clutter",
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
      "the Archive gives the unreviewed Burmese dossier its command",
      await (async () => {
        const archive = await (await get("/library", cookie)).text();
        return archive.includes(`/reviewed ${DOSSIER_ID}`) && archive.includes("Waiting for your review");
      })(),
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
    const nav = (b: string): string => b.slice(b.indexOf('<nav aria-label="Main">'), b.indexOf("</nav>"));
    check(
      "the menu has three places: Desk, Work, Archive",
      nav(libraryBody) === '<nav aria-label="Main"><a href="/">Desk</a><a href="/work">Work</a><a href="/library" class="on">Archive</a>',
      nav(libraryBody)
    );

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
      "The Desk is scoped: no draft from the other workspace",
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
    const oldPlanner = await Promise.all(["/planner", "/planner?book=abc123", "/planner?book=%3Cscript%3E"].map((x) => get(x, channelWs)));
    check("the old Planner leads to Work, or to that book", oldPlanner.map((x) => x.headers.get("location")).join(" ") === "/work /books/abc123 /work");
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
    const rightsPart = pdBook.slice(pdBook.indexOf("<main"), pdBook.indexOf('id="stage-2"'));
    const main = pdBook.slice(pdBook.indexOf("<main"), pdBook.indexOf("</main>"));
    check(
      "book page lists six proofs: noted ones unverified, the rest missing",
      (rightsPart.match(/<li><span class="proof proof-unverified"/g) ?? []).length === 5 && // four notes and dm's own rule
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
    check("book page says how to record a check", main.includes(`data-copy="/check ${pdKey} 2"`) && (main.match(/<details open class="stage"/g) ?? []).length === 1 && main.includes('<details open class="stage" id="stage-1">'));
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
    const [repBooks, repLib, repScout, repToday, repWork] = await Promise.all(
      ["/books", "/library", "/dossiers/wt-rep-1", "/", "/work"].map(async (p) => (await get(p, channelWs)).text())
    );
    for (const id of ["wt-rep-1", "wt-rep-2"]) await db.delete(dossiers).where(eq(dossiers.id, id));
    check(
      "repeat scouts show one book, and say they disagreed",
      (repBooks!.match(/<h3>repeat {2}me<\/h3>/gi) ?? []).length === 1 &&
        repBooks!.includes("Found by 2 scouts") &&
        repBooks!.includes("Scouts disagreed on its rights: unknown, public domain.")
    );
    check("repeats collapse in the Archive", repLib!.includes("Latest of 2 versions"));
    check(
      "the channel Desk leads with the furthest book, the others are in Work",
      repToday!.includes("Can you narrate မြန်မာဝတ္ထု? Not proven yet.") && !repToday!.includes("repeat  me") && /more books?<\/a> to decide on/.test(repToday!) && repWork!.includes(">repeat  me</a></h3>")
    );

    // 8b-0. A company's client stories: answer, approve, say it is posted, write down who called.
    {
      const coWs = channelWs.replace("dm_ws=audiobooks", "dm_ws=co-define");
      const dir = join(OUTPUT_ROOT, "co-define", "stories");
      const story = (extra = ""): string =>
        `title: Story <b>\nline: It works.\nwho: For shops.\nrank: 1\nquestions:\n  - { id: may, ask: May you show it?, permission: true }\n  - { id: long, ask: How long did it take? }\n${extra}`;
      const postFile = join(dir, "wt-story", "posts", "facebook.md");
      const put = (id: string, body: string, post = ""): void => {
        mkdirSync(join(dir, id, "posts"), { recursive: true });
        writeFileSync(join(dir, id, "story.yaml"), body);
        if (post) writeFileSync(postFile, `---\npictures:\n  - alt: A picture\n---\n\n### Post\n\n${post}\n\nSecond line\n\n### Picture\n\nBig **words**\n`);
      };
      const log = join(OUTPUT_ROOT, "co-define", "edits.jsonl");
      rmSync(log, { force: true });
      rmSync(dir, { recursive: true, force: true });
      const deskBefore = (await (await get("/", coWs)).text()).includes(">Desk</a>") && (await get("/stories", coWs)).status === 404;
      put("wt-story", story(), "Hello <i>you</i>");
      put("wt-bad", "title: Broken\n");
      writeFileSync(join(dir, "home.yaml"), "goal: The goal\nheadline: The headline\n");
      const main = async (path: string): Promise<string> => (await get(path, coWs)).text();
      const post = (path: string, fields: Record<string, string>, c = coWs): Promise<Response> =>
        fetch(`${base}${path}`, { method: "POST", redirect: "manual", body: new URLSearchParams(fields), headers: { cookie: c } });
      const field = (page: string, name: string): string => page.match(new RegExp(`name="${name}" value="([^"]*)"`))?.[1] ?? "";
      const lines = (file: string): number => (existsSync(join(dir, file)) ? readFileSync(join(dir, file), "utf8").trim().split("\n").filter(Boolean).length : 0);
      try {
        const home = await main("/");
        check("with stories, a company opens on its goal and the step that waits", deskBefore && home.includes("The headline") && home.includes("Answer 2 short questions") && home.includes("Story &lt;b&gt;") && home.includes(">Enquiries</a>"));
        check("a story that cannot be read is listed with the reason", home.includes("This story cannot be read. story.yaml:") && (await get("/stories/wt-bad", coWs)).status === 500);
        check("the other workspace has no stories", (await get("/stories/wt-story", channelWs)).status === 404 && (await get("/enquiries", channelWs)).status === 404);

        const first = await main("/stories/wt-story/facebook");
        const token = field(await main("/stories/wt-story"), "token");
        const print = field(first, "print");
        const early = await post("/stories/wt-story/facebook", { token, print, action: "approve" });
        check("nothing can be approved before you may show the project", early.status === 409 && !first.includes("Approve this") && first.includes("First say whether you may show this project"));
        const forged = await post("/stories/wt-story/answers", { "q-may": "yes" });
        const anon = await post("/stories/wt-story/answers", { token, "q-may": "yes" }, "");
        const other = await post("/stories/wt-story/answers", { token, "q-may": "yes" }, channelWs);
        const odd = await post("/stories/wt-story/answers", { token, "q-may": "maybe" });
        const long = await post("/stories/wt-story/answers", { token, "q-long": "x".repeat(2001) });
        check("answers need a session, this page's token, this workspace, and a fair size", forged.status === 403 && anon.status === 302 && other.status === 404 && odd.status === 400 && long.status === 413 && lines("log.jsonl") === 0);

        await post("/stories/wt-story/answers", { token, "q-may": "no", "q-long": "Two <i>days</i>" });
        const no = await main("/stories/wt-story");
        const refused = await post("/stories/wt-story/facebook", { token, print, action: "approve" });
        check("a no is kept, shown, and still blocks approval", no.includes("You said you may not show this yet") && no.includes("Two &lt;i&gt;days") && refused.status === 409);
        await post("/stories/wt-story/answers", { token, "q-may": "yes", "q-long": "" });
        const yes = await main("/stories/wt-story");
        check("an empty box keeps the earlier answer, and new answers wait to be written in", yes.includes("Two &lt;i&gt;days") && yes.includes("Your answers are saved. Claude Code writes them into the posts next."));

        const undrawn = await post("/stories/wt-story/facebook", { token, print, action: "approve" });
        check("every page has the Dark switch, and its colour is set before the page is painted", ((h) => h.includes("data-dark") && h.indexOf("dm-dark") > 0 && h.indexOf("dm-dark") < h.indexOf("</head>"))(await main("/")));
        const images = (): string[] => readdirSync(join(dir, "wt-story", "posts")).filter((f) => f.endsWith(".png"));
        await post("/stories/wt-story/facebook", { token, print, action: "draw" });
        const firstPicture = images()[0] ?? "";
        const look = await main("/stories/wt-story/facebook");
        check("a post has Edit but not the book pages' Reading mode", look.includes("data-edit-mode") && !look.includes("data-reading") && look.indexOf("/static/app.js") > look.indexOf("</head>"));
        check("a post cannot be approved before its picture is drawn", undrawn.status === 409 && first.includes("Not drawn yet") && images().length === 1 && look.includes(`/posts/${firstPicture}`) && !look.includes("Not drawn yet"));

        const soon = await post("/stories/wt-story/facebook", { token, print, action: "posted" });
        await post("/stories/wt-story/facebook", { token, print, action: "approve" });
        const approved = await main("/stories/wt-story/facebook");
        const kit = await main("/ready");
        await connectChecks({ dir, print, token, main, post, coWs, base });
        const gone = await post("/stories/wt-story/facebook", { token, print, action: "posted", back: "ready" });
        check(
          "Ready to post holds an approved post with its picture and words, until you say it is posted",
          kit.includes("Story &lt;b&gt;") && kit.includes('data-copy="Hello &lt;i&gt;you&lt;/i&gt;') && kit.includes('download="wt-story-facebook.png"') && gone.headers.get("location") === "/ready" && (await main("/ready")).includes("Nothing is waiting to be posted.")
        );
        check("a post is approved first, then marked as posted by you", soon.status === 409 && approved.includes("You approved this") && approved.includes("I posted it") && (await main("/stories")).includes("0 enquiries"));
        check("Copy gives the words of the post, escaped", approved.includes('data-copy="Hello &lt;i&gt;you&lt;/i&gt;\n\nSecond line"') && !approved.includes("<i>you"));

        put("wt-story", story(`used: "${new Date(Date.now() + 1000).toISOString()}"\n`), "Hello again");
        const stale = await post("/stories/wt-story/facebook", { token, print, action: "approve" });
        const changed = await main("/stories/wt-story/facebook");
        check("a changed post must be read again", stale.status === 409 && changed.includes("This changed after your approval") && (await main("/stories/wt-story")).includes("This changed. Read it again"));
        await post("/stories/wt-story/facebook", { token, print, action: "change", note: "Shorter <u>" });
        check("a note on an older version is still kept", readFileSync(join(dir, "log.jsonl"), "utf8").includes("Shorter <u>"));

        const edit = (body: object, c = coWs, at = "/stories/wt-story/facebook/edit"): Promise<Response> =>
          fetch(`${base}${at}`, { method: "POST", redirect: "manual", body: JSON.stringify(body), headers: { cookie: c, "content-type": "application/json" } });
        const line = { token, scene: 0, block: 0, before: "Hello again", after: "Hello, shop owner" };
        const refusals = [
          await edit({ ...line, token: "x" }),
          await edit(line, ""),
          await edit(line, channelWs),
          await edit({ ...line, before: "Not there" }),
          await edit({ ...line, block: -1, before: "Post", after: "Other" }),
          await edit(line, coWs, "/stories/wt-story/myspace/edit"),
          await edit({ ...line, scene: 1, before: "Big **words**", after: "" }),
        ].map((r) => r.status);
        check("a post line is changed only from this page, on the line you saw", refusals.join() === "403,302,403,409,409,404,409" && !existsSync(log) && readFileSync(postFile, "utf8").includes("Hello again"));
        const saved = await edit(line);
        const kept = images()[0];
        const onPicture = await edit({ token, scene: 1, block: 0, before: "Big **words**", after: "Small **words**" });
        const edits = readFileSync(log, "utf8");
        check("your edit is saved in the post and kept to learn from", saved.status === 200 && readFileSync(postFile, "utf8").includes("Hello, shop owner\n\nSecond line") && edits.includes('"pack":"wt-story/facebook"') && kept === firstPicture);
        check("new words on a picture draw it again, and the old one goes", onPicture.status === 200 && images().length === 1 && images()[0] !== firstPicture);
        check("the page says how many edits wait to be learned", (await main("/stories/wt-story/facebook")).includes("2 edits of yours not learned yet"));
        writeFileSync(join(OUTPUT_ROOT, "co-define", "voice-facebook.md"), `---\nlearned: "${new Date(Date.now() + 1000).toISOString()}"\n---\n\n- **Short.** Say <b>less</b>.\n`);
        const taught = await main("/stories/wt-story/facebook");
        check("what was learned is shown for its own platform", taught.includes("Say &lt;b&gt;less") && !taught.includes("not learned yet"));
        writeFileSync(join(dir, "wt-story", "posts", "myspace.md"), "x");
        check("a post for a platform nobody set up is reported", (await main("/stories")).includes("posts/myspace.md: platforms.yaml has no platform"));
        rmSync(join(dir, "wt-story", "posts", "myspace.md"));

        // The plan: more ideas about one project, a day, and setting aside.
        const idea = (extra = ""): string => `title: Idea <i>\nline: One thing.\nwho: For shops.\nof: wt-story\nfor: [facebook]\nday: "2099-01-05"\nwhy: Because.\n${extra}`;
        put("wt-idea", idea());
        const ideaPost = join(dir, "wt-idea", "posts", "facebook.md");
        writeFileSync(ideaPost, "---\npictures:\n  - alt: A picture\n---\n\n### Post\n\nIdea words\n\n### Picture\n\nBig\n");
        const plan = await main("/plan");
        check("the plan lists each idea with its day and its posts, escaped", plan.includes("Idea &lt;i&gt;") && plan.includes("5 January, suggested") && plan.includes('href="/stories/wt-idea/facebook"') && plan.includes("wt-bad cannot be read"));
        check("an idea is in the plan, not among the projects", !(await main("/stories")).includes("Idea &lt;i&gt;") && (await main("/")).includes("5 January, suggested") && (await get("/plan", channelWs)).status === 404);
        await post("/stories/wt-idea/facebook", { token, print: "", action: "draw" });
        const ideaPrint = field(await main("/stories/wt-idea/facebook"), "print");
        await post("/stories/wt-story/answers", { token, "q-may": "no" });
        const guarded = await post("/stories/wt-idea/facebook", { token, print: ideaPrint, action: "approve" });
        await post("/stories/wt-story/answers", { token, "q-may": "yes" });
        const allowed = await post("/stories/wt-idea/facebook", { token, print: ideaPrint, action: "approve" });
        check("the project's permission guards every idea about it", guarded.status === 409 && [302, 303].includes(allowed.status));
        const before = lines("log.jsonl");
        const wrongDays = [
          await post("/plan/wt-idea", { token, action: "day", day: "2099-02-31" }),
          await post("/plan/wt-idea", { token, action: "day", day: "2020-01-01" }),
          await post("/plan/wt-idea", { token, action: "publish" }),
          await post("/plan/nope", { token, action: "aside" }),
          await post("/plan/wt-idea", { action: "aside" }),
          await post("/plan/wt-idea", { token, action: "aside" }, channelWs),
        ].map((r) => r.status);
        check("the plan refuses a wrong day, an unknown button and another page's form", wrongDays.join() === "400,400,400,404,403,404" && lines("log.jsonl") === before);
        await post("/plan/wt-idea", { token, action: "day", day: "2099-03-04" });
        const moved = await main("/plan");
        await post("/plan/wt-idea", { token, action: "aside" });
        const aside = await main("/plan");
        await post("/plan/wt-idea", { token, action: "back" });
        check("you choose the day, set an idea aside and bring it back", moved.includes("4 March</p>") && aside.includes("Put it back in the plan") && !(await main("/plan")).includes("Put it back in the plan"));
        put("wt-idea", idea().replace("of: wt-story", "of: gone"));
        check("an idea without its project is reported, never shown unguarded", (await main("/plan")).includes("there is no readable project &quot;gone&quot;") && (await get("/stories/wt-idea", coWs)).status === 500);
        rmSync(join(dir, "wt-idea"), { recursive: true, force: true });

        const unsaid = await post("/enquiries", { token, who: "Shop", wants: "A site" });
        const wrongStory = await post("/enquiries", { token, who: "Shop", wants: "A site", story: "nope" });
        await post("/enquiries", { token, who: "Shop <b>", wants: "A site", story: "wt-story" });
        const list = await main("/enquiries");
        const eid = list.match(/action="\/enquiries\/([a-f0-9]+)"/)?.[1] ?? "";
        check("an enquiry says which story brought it, escaped", unsaid.status === 400 && wrongStory.status === 400 && list.includes("Shop &lt;b&gt;") && (await main("/stories")).includes("1 enquiry"));
        check("answers and enquiries are never handed out as files", (await get("/assets/co-define/stories/enquiries.jsonl", coWs)).status === 404 && (await get("/assets/co-define/stories/log.jsonl", coWs)).status === 404);
        await post(`/enquiries/${eid}`, { token, state: "won" });
        const won = (await main("/enquiries")).includes("st-approved\">Won");
        await post(`/enquiries/${eid}`, { token, state: "remove" });
        check("an enquiry can move on, and be removed for good", won && lines("enquiries.jsonl") === 0 && (await post(`/enquiries/${eid}`, { token, state: "won" })).status === 404);
        const team = await main("/team");
        const started = await post("/team", { token, action: "start" });
        const strays = [await post("/team", { action: "start" }), await post("/team", { token, action: "start" }, channelWs), await post("/team", { token, action: "publish" })].map((r) => r.status);
        check("Team says who does what, and starts nothing without a model or this page's form", team.includes("<h1>Team</h1>") && team.includes("Learner") && team.includes("is not running here") && !team.includes('value="start"') && started.status === 409 && strays.join() === "403,403,400" && !existsSync(join(OUTPUT_ROOT, "team.lock")));
        const read = await main("/stories/wt-story/facebook");
        check("the decision stands beside the post, and the menu has five places", read.indexOf('class="beside"') < read.indexOf('id="decide"') && read.includes('<a href="/team">Team</a></nav>') && read.includes('href="/library">Archive</a>'));
        check("Help shows the stories journey", (await main("/help")).includes("From a project to a client"));

        writeFileSync(join(dir, "log.jsonl"), "not json\n");
        const broken = await get("/", coWs);
        check("a damaged answer is reported, not skipped", broken.status === 500 && (await broken.text()).includes("log.jsonl cannot be read"));
      } finally {
        rmSync(dir, { recursive: true, force: true });
        rmSync(log, { force: true });
        rmSync(join(OUTPUT_ROOT, "co-define", "voice-facebook.md"), { force: true });
      }
    }

    // 8b-1. The channel's book workspace: choose, approve, ask for a change. The only buttons that save anything.
    {
      const showsDir = join(OUTPUT_ROOT, "audiobooks", "shows");
      const packFile = join(OUTPUT_ROOT, "audiobooks", "packs", "900-wt-show.md");
      const log = join(showsDir, "decisions.jsonl");
      const yaml = (title: string, extra = ""): string =>
        `title: ${title}\nauthor: A. Writer\nlength: One hour\npitch: A pitch.\nwhy: { verdict: Do it., reasons: [{ title: Short, text: It is short. }] }\n${extra}`;
      const plan = (stops: string): string => `plan: { parts: [{ title: One, chapters: [1], minutes: 9, opens: A door., stops: ${stops} }] }\n`;
      const put = (id: string, body: string): void => {
        mkdirSync(join(showsDir, id), { recursive: true });
        writeFileSync(join(showsDir, id, "show.yaml"), body);
      };
      rmSync(showsDir, { recursive: true, force: true });
      put("wt-one", yaml("Book One <b>", `rank: 1\n${plan("A key.")}`));
      put("wt-two", yaml("Book Two", "rank: 2\n"));
      put("wt-bad", "title: Broken\n");
      const main = async (path: string): Promise<string> => (await get(path, channelWs)).text();
      const post = (path: string, fields: Record<string, string>, c = channelWs): Promise<Response> =>
        fetch(`${base}${path}`, { method: "POST", redirect: "manual", body: new URLSearchParams(fields), headers: { cookie: c } });
      const field = (page: string, name: string): string => page.match(new RegExp(`name="${name}" value="([^"]*)"`))?.[1] ?? "";
      const saved = (): string[] => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);
      try {
        const choose = await main("/");
        const token = field(choose, "token");
        check("with books from the team, the channel opens on the choice, best first", choose.includes("<h1>Choose a book</h1>") && choose.indexOf("Book One") < choose.indexOf("Book Two") && choose.includes("Book One &lt;b&gt;"));
        check("a book that cannot be read is listed with the reason", choose.includes("This book cannot be read. show.yaml:") && (await get("/shows/wt-bad", channelWs)).status === 500);
        check("the other workspace has none of this", !(await (await get("/", cookie)).text()).includes("Book One") && (await get("/shows/wt-one", cookie)).status === 404);

        const jobsBefore = (await db.select().from(jobs)).length;
        const anon = await post("/shows/wt-one/decide", { token, action: "choose" }, "");
        const forged = await post("/shows/wt-one/decide", { action: "choose" });
        const otherWs = await post("/shows/wt-one/decide", { token: field(choose, "token"), action: "choose" }, cookie);
        check("no session, no token or another workspace: refused, nothing saved", anon.status === 302 && forged.status === 403 && otherWs.status === 403 && saved().length === 0, `${anon.status} ${forged.status} ${otherWs.status}`);

        const chose = await post("/shows/wt-one/decide", { token, action: "choose" });
        const home = await main("/");
        check("choosing a book makes it the home page, with one next step", chose.status === 302 && home.includes("Read the plan, then approve it") && home.includes(">This book</a>") && saved().length === 1);

        const planPage = await main("/shows/wt-one/plan");
        const print = field(planPage, "print");
        const empty = await post("/shows/wt-one/decide", { token, section: "plan", print, action: "change", note: "  " });
        const long = await post("/shows/wt-one/decide", { token, section: "plan", print, action: "change", note: "x".repeat(2001) });
        const huge = await post("/shows/wt-one/decide", { token, section: "plan", print, action: "change", note: "x".repeat(70_000) });
        const wrong = await post("/shows/wt-one/decide", { token, section: "launch", print, action: "approve" });
        const read = await post("/shows/wt-one/decide", { token, section: "why", print, action: "approve" });
        check("an empty, long or misplaced decision is refused, nothing saved", [empty, long, huge, wrong, read].map((r) => r.status).join() === "400,413,413,400,400" && saved().length === 1, [empty, long, huge, wrong, read].map((r) => r.status).join());

        await post("/shows/wt-one/decide", { token, section: "plan", print, action: "change", note: "Shorter <i>please</i>\nနည်းနည်း တိုပါ" });
        const asked = await main("/shows/wt-one/plan");
        check("a note is saved, shown escaped, and says who does it next", asked.includes("You asked for a change") && asked.includes("Shorter &lt;i&gt;please") && asked.includes("နည်းနည်း တိုပါ") && asked.includes('<a href="/team">team</a> does it next'));

        await post("/shows/wt-one/decide", { token, section: "plan", print, action: "change", note: "And a second note" });
        const twice = await main("/shows/wt-one/plan");
        check("a second note does not hide the first", twice.includes("Shorter &lt;i&gt;please") && twice.includes("And a second note"));

        put("wt-one", yaml("Book One", plan("A letter, unquoted.")));
        const strays = await get("/shows/wt-one", channelWs);
        check("a stray comma in show.yaml is reported, not dropped", strays.status === 500 && /unquoted/.test(await strays.text()));
        put("wt-one", yaml("Book One", plan("A letter.")));
        const revised = await main("/shows/wt-one/plan");
        const stale = await post("/shows/wt-one/decide", { token, section: "plan", print, action: "approve" });
        check("a changed plan is your turn again, and the old text cannot be approved", revised.includes("This changed after your note") && stale.status === 409 && saved().length === 3);
        await post("/shows/wt-one/decide", { token, section: "plan", print: field(revised, "print"), action: "approve" });
        check("an approved plan makes part 1 the next step", (await main("/")).includes("Part 1 is next") && (await main("/shows/wt-one/plan")).includes("You approved the plan"));

        mkdirSync(dirname(packFile), { recursive: true });
        writeFileSync(packFile, "---\ntitle: Script one\nline: books\nshow: wt-one\npart: 1\n---\n### Start\n\nHello.\n");
        const script = await main("/work/pack/900-wt-show");
        check(
          "a script has a reading mode, set before the page is painted; other pages do not",
          script.includes('role="switch"') && script.indexOf("/static/app.js") < script.indexOf("</head>") && script.split("/static/app.js").length === 2 && !(await main("/")).includes('class="read-bar"')
        );
        check("a finished script is the next step, with its own buttons", (await main("/")).includes("Part 1 is written") && script.includes("Approve this script"));
        await post("/shows/wt-one/decide", { token, section: "script-1", print: field(script, "print"), action: "approve" });

        const rootDir = dirname(showsDir), editLog = join(rootDir, "edits.jsonl"), voiceFile = join(rootDir, "voice.md");
        const whole = "---\ntitle: Script one\nline: books\nshow: wt-one\npart: 1\n---\n### Start\n\nHello.\n\n*pause*\n\nSame.\n\nSame.\n\n### End\n\nBye.\n\n---\n\n## Sources\n\nKept.\n";
        rmSync(editLog, { force: true });
        rmSync(voiceFile, { force: true });
        try {
          writeFileSync(packFile, whole);
          const edit = (scene: number, block: number, before: string, after: string, c = channelWs, t = token): Promise<Response> =>
            fetch(`${base}/work/pack/900-wt-show/edit`, { method: "POST", redirect: "manual", body: JSON.stringify({ token: t, scene, block, before, after }), headers: { cookie: c, "content-type": "application/json" } });
          const now = (): string => readFileSync(packFile, "utf8");
          const refused = [
            await edit(0, 0, "Hello.", "X", ""), await edit(0, 0, "Hello.", "X", channelWs, "bad"), await edit(0, 0, "Hello.", "X", cookie),
            await edit(0, 0, "Old words.", "X"), await edit(0, 0, "Hello.", "a\n---\nb"), await edit(0, 0, "Hello.", "### New"), await edit(0, -1, "Start", ""), await edit(1, 0, "Bye.", ""), await edit(9, 0, "Bye.", "X"),
            await edit(0, 0, "Hello.", "x".repeat(70_000)),
          ].map((r) => r.status);
          check("an edit without a session or token, of old words, or that would break the script is refused", refused.join() === "302,403,403,409,409,409,409,409,409,413" && now() === whole && !existsSync(editLog), refused.join());

          const page = await main("/work/pack/900-wt-show");
          check("only a book's own script can be edited", page.includes("data-edit-mode") && page.includes('data-src="*pause*"') && !(await main("/shows/wt-one/plan")).includes("data-edit-mode"));
          await edit(0, 3, "Same.", "Second <b>only</b>.\n\nနောက်တစ်ကြောင်း");
          await edit(1, -1, "End", "The end");
          const after = await main("/work/pack/900-wt-show");
          check(
            "an edit changes that line and nothing else, is shown escaped, and makes the script your turn again",
            now() === whole.replace("Same.\n\n### End", "Second <b>only</b>.\n\nနောက်တစ်ကြောင်း\n\n### The end") && after.includes("Second &lt;b&gt;only") && after.includes("Approve this script"),
            now()
          );
          await edit(0, 0, "Hello.", "");
          await edit(0, 0, "", "Hello.");
          await edit(0, 3, "Second <b>only</b>.", "Second.");
          const net = newEdits("audiobooks");
          check("the record keeps every edit, and what is learned leaves out what was undone or changed again", readEdits("audiobooks").length === 5 && net.length === 2 && net[0]!.before === "Same." && net[0]!.after === "Second.\n\nနောက်တစ်ကြောင်း", JSON.stringify(net));
          check("the Team page has a job to learn from new edits", (await main("/team")).includes("Learn from your script edits"));
          writeFileSync(voiceFile, `---\nlearned: "${readEdits("audiobooks").at(-1)!.at}"\n---\n\n### Always\n\n- **Short lines.** One <i>idea</i> each.\n`);
          const learned = await main("/team");
          check("what was learned is shown, and nothing waits", learned.includes("<strong>Short lines.</strong> One &lt;i&gt;idea") && !learned.includes("Learn from your script edits") && newEdits("audiobooks").length === 0);
        } finally {
          rmSync(editLog, { force: true });
          rmSync(voiceFile, { force: true });
        }
        // Ready to post: a part needs your approval, the rights, a recording and its video. Only then the kit appears.
        {
          const launch = (rights: string): string => `rank: 1\ncover: cover.png\n${plan("A key.")}launch: { order: [Weekly], titles: [One], descriptionMy: About <it>, askMy: Why?, rights: [${rights}] }\n`;
          put("wt-one", yaml("Book One", launch("Check the term")));
          cpSync("tenants/co-define/logo.png", join(showsDir, "wt-one", "cover.png"));
          writeFileSync(packFile, "---\ntitle: Script one\nline: books\nshow: wt-one\npart: 1\n---\n### Start\n\nA.\n\n### Middle\n\nB.\n\n### End\n\nC.\n");
          const ok = async (section: string, page: string): Promise<number> => {
            const prints = [...(await main(page)).matchAll(/name="section" value="([^"]*)"><input type="hidden" name="print" value="([^"]*)"/g)];
            return (await post("/shows/wt-one/decide", { token, section, print: prints.find((m) => m[1] === section)?.[2] ?? "", action: "approve" })).status;
          };
          const send = (body: Buffer, type: string, t = token): Promise<Response> =>
            fetch(`${base}/ready/wt-one/1/recording`, { method: "POST", redirect: "manual", body: new Uint8Array(body), headers: { cookie: channelWs, "x-form-token": t, "x-file-type": type } });
          const start = await main("/ready");
          await ok("plan", "/shows/wt-one/plan");
          await ok("script-1", "/work/pack/900-wt-show");
          await ok("launch", "/shows/wt-one/launch");
          const unchecked = await main("/ready");
          await ok("rights", "/shows/wt-one/launch");
          check("each part shows the one thing it needs next", start.includes("Read the script") && unchecked.includes("See what to check") && (await main("/ready")).includes('data-upload="/ready/wt-one/1/recording"') && (await main("/")).includes("Record part 1"));

          const wav = Buffer.alloc(44 + 40 * 8000, 128); // 40 silent seconds
          wav.write("RIFF", 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
          wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(8000, 28); wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34); wav.write("data", 36); wav.writeUInt32LE(40 * 8000, 40);
          const audio = join(showsDir, "wt-one", "audio");
          const bad = [await send(wav, ".wav", "forged"), await send(wav, ".exe"), await send(Buffer.alloc(0), ".wav"), await send(wav, "/../../x.wav")].map((r) => r.status);
          const kept = existsSync(audio) ? readdirSync(audio).filter((f) => !/^part-1\.wav$/.test(f)) : [];
          check("a recording needs the page's own form, a sound file and some sound", bad.slice(0, 3).join() === "403,400,400" && kept.length === 0, `${bad.join()} ${kept.join()}`);
          rmSync(audio, { recursive: true, force: true });
          await send(Buffer.from("not sound"), ".wav");
          const broke = await post("/ready/wt-one/1", { token, action: "video" });
          check("a video that cannot be made says why, and leaves nothing behind", broke.status === 500 && (await broke.text()).includes("Your recording is safe.") && readdirSync(audio).join() === "part-1.wav");
          await send(wav, ".wav");
          check("a new recording never deletes the old one", readdirSync(audio).filter((f) => f.startsWith("old-")).length === 1);

          const early = await post("/ready/wt-one/1", { token, action: "posted" });
          const { videoOf, readTimes } = await import("../src/show/recording.js");
          if (process.platform === "darwin") {
            await Promise.all([post("/ready/wt-one/1", { token, action: "video" }), post("/ready/wt-one/1", { token, action: "video" })]);
            const { listShows } = await import("../src/show/store.js");
            const entry = listShows("audiobooks").find((x) => x.id === "wt-one")!;
            const made = "show" in entry ? videoOf("audiobooks", entry.show, 1) : null;
            const film = await get(`/assets/audiobooks/shows/wt-one/audio/${made?.file}`, channelWs);
            check("the video is as long as the recording, and is made once", made?.seconds === 40 && film.headers.get("content-type") === "video/mp4" && readdirSync(audio).filter((f) => f.endsWith(".mp4")).length === 1);
            const times = (t: string[]): Promise<Response> => fetch(`${base}/ready/wt-one/1`, { method: "POST", redirect: "manual", headers: { cookie: channelWs }, body: new URLSearchParams([["token", token], ["action", "times"], ...t.map((x) => ["t", x])]) });
            const wrong = await times(["0:00", "0:05", "0:20"]);
            await times(["0:00", "0:12", "0:25"]);
            const kit = await main("/ready");
            check("the kit has the title, the words with chapters, the video and the thumbnail", early.status === 409 && wrong.status === 400 && kit.includes('data-copy="Script one"') && kit.includes("About &lt;it&gt;\n\n0:00 Start\n0:12 Middle\n0:25 End\n\nWhy?\n\nBook One, A. Writer") && kit.includes("does not take &lt; or &gt;") && kit.includes('download="wt-one-part-1.mp4"') && kit.includes('download="wt-one-part-1.png"'));
            put("wt-one", yaml("Book One", launch("Check the term, And the translator")));
            await ok("launch", "/shows/wt-one/launch");
            check("a changed rights list has to be checked again", (await main("/ready")).includes("See what to check") && (await post("/ready/wt-one/1", { token, action: "posted" })).status === 409);
            await ok("rights", "/shows/wt-one/launch");
            await post("/ready/wt-one/1", { token, action: "posted" });
            check("a posted part leaves the list", (await main("/ready")).includes("Everything written so far is posted.") && (await main("/")).includes("Every part is on the channel"));
          }
          const refused = [["0:00", "1:00"], ["0:01", "1:00", "2:00"], ["0:00", "2:00", "1:00"], ["0:00", "1:00", "9:55"], ["0:00", "x", "2:00"]].filter((t) => { try { readTimes(t, 600); return false; } catch { return true; } });
          check("chapter times YouTube would ignore are refused", refused.length === 5 && readTimes(["0:00", "1:05", "1:00:00"], 4000).join() === "0,65,3600");
        }
        put("wt-one", yaml("Book One", plan("Something else.")));
        check("editing an approved plan withdraws the approval", (await main("/")).includes("The plan changed. Read it again.") && (await main("/shows/wt-one/plan")).includes("This changed after your approval"));
        check("deciding starts no job", (await db.select().from(jobs)).length === jobsBefore);

        writeFileSync(packFile, "---\ntitle: Test script\nline: books\nshow: wt-two\npart: 1\n---\n### Start\n\nHello.\n");
        const early = await main("/shows/wt-two/script");
        check("a test script is listed before its book has a plan", early.includes(">Test script</a>") && early.includes("as a test"));

        put("wt-two", yaml("Book Two", `rank: 2\nhold: Settle the rights.\n${plan("A key.").replace("minutes: 9, ", "")}`));
        const heldPlan = await main("/shows/wt-two/plan");
        const jumped = await post("/shows/wt-two/decide", { token, section: "plan", print: field(heldPlan, "print"), action: "approve" });
        check("a book on hold says why, and cannot be approved", heldPlan.includes("Settle the rights.") && !heldPlan.includes("Approve the plan") && heldPlan.includes("not measured yet") && jumped.status === 409 && (await main("/shows")).includes("Settle the rights."));

        const withBook = (second: string): string =>
          yaml("Book Two", `rank: 2\nbook: { short: In short., chapters: [{ title: First, heading: ONE, text: a }, { title: Second, heading: ${second}, text: b }] }\n`);
        put("wt-two", withBook("TWO"));
        check("without a file, the tab says the original is missing", (await main("/shows/wt-two/book")).includes("The original book is not on file here"));
        writeFileSync(join(showsDir, "wt-two", "original.txt"), "Contents\n\nONE\n\nTWO\n\nONE\n\nIt _began_ <b>here</b>.\n\nTWO\n\nIt ended.\n\n*** END OF THE BOOK ***\nLicence words\n");
        const [bookTab, ch1, ch2, ch3] = [await main("/shows/wt-two/book"), await main("/shows/wt-two/read/1"), await main("/shows/wt-two/read/2"), await get("/shows/wt-two/read/3", channelWs)];
        check(
          "the whole original book can be read, chapter by chapter, without the contents page or licence",
          bookTab.includes("2 chapters, 5 words") && ch1.includes("It <em>began</em> &lt;b&gt;here&lt;/b&gt;.") && !ch1.includes("It ended") && ch2.includes("It ended.") && !ch2.includes("Licence") && ch3.status === 404
        );
        const matched = (to: string): string => `---\ntitle: Test script\nline: books\nshow: wt-two\npart: 1\noriginal:\n  - [{ chapter: 1, from: it began, to: "${to}" }]\n  - []\n---\n### Start\n\nHello.\n\n### Next\n\nMore.\n`;
        writeFileSync(packFile, matched("here"));
        const beside = await main("/work/pack/900-wt-show");
        writeFileSync(packFile, matched("not there"));
        const lost = await get("/work/pack/900-wt-show", channelWs);
        check(
          "each scene carries its passage of the original, and a passage that is not found is reported beside a readable script",
          beside.includes("<p>It <em>began</em> &lt;b&gt;here") && beside.includes("Nothing in the book stands behind this scene") && lost.status === 200 && (await lost.text()).includes("is not in chapter 1 after the first words")
        );
        put("wt-two", withBook("THREE"));
        const gap = await get("/shows/wt-two/book", channelWs);
        check("a chapter missing from the original is reported", gap.status === 500 && (await gap.text()).includes("is not in original.txt"));

        writeFileSync(log, `${readFileSync(log, "utf8")}not json\n`);
        const broken = await get("/", channelWs);
        check("a damaged decision is reported, not skipped", broken.status === 500 && (await broken.text()).includes("decisions.jsonl cannot be read"));
      } finally {
        rmSync(showsDir, { recursive: true, force: true });
        rmSync(packFile, { force: true });
      }
    }

    // 8b-2. Work and one book: queue order, five stages, exact commands, and nothing claimed that dm cannot know.
    const planner = async (c: string, q = ""): Promise<string> => {
      const b = await (await get(q ? `/books/${q.replace("?book=", "")}` : "/work", c)).text();
      return b.slice(b.indexOf("<main"), b.indexOf("</main>"));
    };
    check("/work without a session → login", (await get("/work")).headers.get("location") === "/" && (await get("/work/pack/x")).headers.get("location") === "/");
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
      "Work queue: furthest stage first, then the newest scout's order",
      order(pl, ["မြန်မာဝတ္ထု", "Old Burmese Classic", "Plan Me", "Fresh Find", "Older Find"])
    );
    check(
      "Work marks one active item and says why it is blocked",
      (pl.match(/>Active(, blocked)?</g) ?? []).length === 1 && pl.includes(">Active, blocked<") &&
        pl.includes("6 rights checks not passed by you. dm’s own rule says commentary only: rights unverified or verification stale.")
    );
    const rowsOf = pl.split('<div class="row">').slice(1, 6);
    check(
      "Work rows say commentary only for every book but the one dm's rule allows",
      rowsOf.length === 5 && rowsOf.every((r) => r.includes("Commentary only, by dm’s own rule.") !== r.includes(">Old Burmese Classic<"))
    );
    check(
      "Work follows work.yaml: each line's name, promise and rules, a paused one says so",
      order(pl, ["Plan Me"]) && pl.indexOf('id="books"') > 0 && pl.indexOf('id="curiosity"') > pl.indexOf('id="books"') &&
        pl.includes("No clear rights, no book.") && /Curiosity <span class="chip chip-idle">Paused/.test(pl) && !/Whole books <span/.test(pl)
    );
    const picked = await planner(channelWs, `?book=${plKey}`);
    check(
      "Book page shows the five stages in order",
      ["1. Rights and edition", "2. Source and translation", "3. Episodes and narration", "4. Cover", "5. Publish and export"]
        .map((n) => picked.indexOf(`<span>${n}</span>`)).every((x, i, a) => x > 0 && (i === 0 || x > a[i - 1]!))
    );
    check(
      "Book page gives an exact /check command per item, edition first",
      [1, 2, 3, 4, 5, 6].every((n) => picked.includes(`data-copy="/check ${plKey} ${n}"`)) && picked.includes("Do item 2, the exact edition, first.")
    );
    check(
      "Book page: a drafted plan is reused, an old scout's rank is never offered to /shortlist",
      picked.includes('data-copy="/shortlist 1"') && pl.includes('data-copy="/shortlist 2"') &&
        picked.includes('<strong>Next in Telegram:</strong> <code class="cmd">/shortlist 1</code>') &&
        (await planner(channelWs, `?book=${bookKey("Older Find", "Test Author")}`)).includes('<strong>Next in Telegram:</strong> <code class="cmd">/episode wt-ch-scout-01 #1</code>')
    );
    check(
      "Book page warns about an uncleared Full reading badge and names what is missing",
      picked.includes("Badge not cleared") && picked.includes("Do not publish this cover. 0 of 6") && picked.includes("No recording is on file.") &&
        picked.includes("The plan holds only an opening.") && picked.includes("dm’s own rule now says commentary only.") &&
        !picked.includes("proof-you")
    );
    check("Book page escapes drafts", picked.includes("&lt;img src=x") && !picked.includes("<img src=x"));
    check(
      "Book page flags what dm cannot do in stages 2 to 5",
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
      check("Book page shows how far the summary is", (await planner(channelWs, `?book=${plKey}`)).includes("1 of 2 chapters summarized"));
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
        "Book page lists your own script and cover checks, escaped, with commands and the file to edit",
        own.includes("7. Names &lt;b&gt;right&lt;/b&gt;") && own.includes(`data-copy="/check ${plKey} 7"`) && own.includes(`data-copy="/check ${plKey} 8"`) &&
          own.includes("tenants/audiobooks/review-checks.yaml") && own.includes("0 of 1 checked by you") && !own.includes("<b>right")
      );
      const target = { kind: "book" as const, id: plKey };
      recordCheck("audiobooks", target, { item: "script:wt-pl-plan:names", result: "ok", note: "compared all", ...by });
      recordCheck("audiobooks", target, { item: "cover:wt-pl-plan:spacing", result: "problem", note: "lines touch", ...by });
      const reviewed = await planner(channelWs, `?book=${plKey}`);
      check(
        "Book page: a reviewed script is verified by you; a cover problem never counts as a rights problem",
        reviewed.includes("1 item checked by you") && reviewed.includes("compared all") && reviewed.includes("lines touch") &&
          reviewed.includes("0 of 6 checked by you") && !reviewed.includes("You found a problem:") && order(await planner(channelWs), ["Plan Me", "Fresh Find"])
      );
      check("an uncleared badge still shows over cover checks", reviewed.includes('Badge not cleared</span></h2>'));
      writeList("script:\n  - id: pace\n    check: The pace is calm\n");
      const edited = await planner(channelWs, `?book=${plKey}`);
      check("Book page shows an edited list on the next load", edited.includes("7. The pace is calm") && !edited.includes("Names &lt;b&gt;") && edited.includes("None listed. Add your own in"));
      writeList("script:\n  - id: a\n    check: One of them\n  - id: a\n    check: Two of them\n");
      const broken = await planner(channelWs, `?book=${plKey}`);
      check("Book page says why a broken list is off and keeps the rights checks", broken.includes("List not readable") && broken.includes("is used twice") && broken.includes(`data-copy="/check ${plKey} 6"`));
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
    check("the Desk and Work agree on the active book", todayAfter.includes("Can you narrate Old Burmese Classic?") && /<h3><a [^>]*>Old Burmese Classic<\/a><\/h3>(?:(?!class="row").)*>Active/s.test(demoted));
    check("Book page: an edition check sets the text to read from", await (async () => {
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
    check("a published stage is the operator's record, not proof", pub.includes("not proof that anything went live") && (await planner(channelWs)).includes("Recorded or published: <a href=\"/books/" + plKey));
    await db.delete(books).where(eq(books.id, "bk-wt-plan"));
    await db.update(books).set({ stage: "episode_plan" }).where(eq(books.id, "bk-wt-unk"));

    await db.insert(jobs).values({
      id: "wt-pl-appr", tenantSlug: TENANT, type: "create", prompt: "Approved, not out", status: "approved", createdAt: new Date(NOW), updatedAt: new Date(NOW),
    });
    const co = await planner(cookie);
    await db.delete(jobs).where(eq(jobs.id, "wt-pl-appr"));
    check(
      "company Work: drafts, then unpublished posts; no books, and no standing topics",
      co.indexOf(`/jobs/${CREATE_JOB}`) > 0 && co.indexOf('data-copy="/retry wt-pl-appr"') > co.indexOf(`/jobs/${CREATE_JOB}`) &&
        !co.includes("Stale topic that failed") &&
        !co.includes("Old Burmese Classic") && !co.includes("Rights and edition")
    );
    check("channel Work never shows company posts", !pl.includes(CREATE_JOB));
    check(
      "Book page: another workspace's or unknown book → 404",
      (await get(`/books/${plKey}`, cookie)).status === 404 && (await get("/books/%3Cscript%3E", channelWs)).status === 404
    );
    // Packs: files in the workspace's own folder.
    {
      const packDir = join(OUTPUT_ROOT, TENANT, "packs");
      mkdirSync(packDir, { recursive: true });
      const put = (id: string, text: string): void => writeFileSync(join(packDir, `${id}.md`), text);
      try {
        put("001-good", "---\ntitle: Why <b>salt</b>?\nline: gone\nnote: Sample\n---\n\n### One\n\n*Picture: a pan*\n\nHello <img src=x>\n\n### Two\n\nBye\n\n---\n\n## Sources\n\n| Part | Source |\n|---|---|\n| 1 | [Paper](https://example.org/p) and [bad](javascript:alert(1)) |\n");
        put("002-bad", "no header at all");
        put("003-mine", "---\ntitle: Chapter one\nline: posts\n---\n\n### One\n\nHi\n");
        const list = await planner(cookie);
        check(
          "a workspace without work.yaml still shows its posts, and Packs no line covers",
          list.includes('id="posts"') && list.includes("Other Packs") && list.includes('href="/work/pack/001-good"') && list.includes("Why &lt;b&gt;salt&lt;/b&gt;?")
        );
        const own = list.slice(list.indexOf('id="posts"'), list.indexOf("Other Packs"));
        check(
          "a Pack sits under the line it names, once",
          own.includes('href="/work/pack/003-mine"') && !own.includes("001-good") && list.split("/work/pack/003-mine").length === 2
        );
        check("a Pack that cannot be read is listed with the reason", list.includes("File not readable") && list.includes("does not start with a --- block"));
        const packRes = await get("/work/pack/001-good", cookie);
        const pack = await packRes.text();
        check(
          "a Pack reads as a script, part by part, escaped, with its sources folded away",
          packRes.status === 200 && (pack.match(/<section data-slide/g) ?? []).length === 2 && pack.includes('<p class="cue">Picture: a pan</p>') &&
            pack.includes("&lt;img src=x&gt;") && !pack.includes("<img src=x") && !pack.includes('href="javascript:') &&
            pack.includes('<a href="https://example.org/p"') && pack.indexOf("Sources and everything behind it") > pack.indexOf("Bye")
        );
        check(
          "Packs stay in their workspace, and a broken one says why",
          (await get("/work/pack/001-good", channelWs)).status === 404 && (await get("/work/pack/..%2F001-good", cookie)).status === 404 &&
            (await (await get("/work/pack/002-bad", cookie)).text()).includes("does not start with a --- block")
        );
      } finally {
        rmSync(packDir, { recursive: true, force: true });
      }
    }
    {
      // The real workspace folder: write one file of our own and remove only that.
      const dir = join(OUTPUT_ROOT, "audiobooks", "packs");
      const own = join(dir, "wt-book-script.md");
      mkdirSync(dir, { recursive: true });
      try {
        writeFileSync(own, `---\ntitle: Plan Me, chapter 1\nline: books\nbook: "${plKey}"\n---\n\n### One\n\nHi\n`);
        const mine = await planner(channelWs, `?book=${plKey}`);
        const other = await planner(channelWs, `?book=${bookKey("Fresh Find", "Test Author")}`);
        check(
          "a book's page lists its own scripts first, and no other book's",
          mine.indexOf("/work/pack/wt-book-script") > mine.indexOf("<h2>Read it</h2>") && mine.indexOf("<h2>Read it</h2>") > 0 &&
            mine.indexOf('class="verdict"') > mine.indexOf("/work/pack/wt-book-script") &&
            other.includes("<h1>Fresh Find</h1>") && !other.includes("Read it</h2>")
        );
      } finally {
        rmSync(own, { force: true });
      }
    }
    check("Work is read-only", !/<form|method="post"/i.test(pl + picked + co));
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
    await crawl(cookie, ["/", "/work", "/library", "/jobs", "/intel", "/help"], "web-test");
    await crawl(channelWs, ["/", "/work", "/library", "/books", "/jobs", "/intel", "/help"], "audiobooks");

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
    check("The Desk embeds the same signature /api/pulse returns", todayNow.includes(`data-sig="${sig}"`), sig);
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
      "Help is in every footer, not in the menu",
      todayNow.lastIndexOf('<a href="/help">Help</a>') > todayNow.indexOf("<footer") && !nav(todayNow).includes("/help")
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
      "The Desk names what has no source, and what dm did not check",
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
